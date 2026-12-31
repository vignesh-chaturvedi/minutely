import { CloseCode, encodeMessage, SCHEMA_VERSION } from '@minutely/protocol'
import { SyncProvider } from '@minutely/sync-client'
import { afterEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { createSyncServer, type SyncServer, type SyncServerOptions } from './server.ts'
import { closeCode, until } from './testing.ts'

let server: SyncServer
const cleanups: (() => void)[] = []

async function start(options?: SyncServerOptions): Promise<string> {
  server = createSyncServer(options)
  return `127.0.0.1:${await server.listen(0, '127.0.0.1')}`
}

function open(host: string, path: string): WebSocket {
  const socket = new WebSocket(`ws://${host}${path}`)
  cleanups.push(() => socket.terminate())
  return socket
}

function connect(host: string, room = 'test'): SyncProvider {
  const doc = new Y.Doc()
  const provider = new SyncProvider({ url: `ws://${host}`, room, doc })
  cleanups.push(() => {
    provider.destroy()
    doc.destroy()
  })
  provider.connect()
  return provider
}

const isOnline = (provider: SyncProvider) => () => provider.getState().status === 'online'

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  await server.close()
})

test('health check reports the schema version', async () => {
  const response = await fetch(`http://${await start()}/healthz`)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ status: 'ok', schemaVersion: SCHEMA_VERSION })
})

test('unknown paths return 404', async () => {
  expect((await fetch(`http://${await start()}/nope`)).status).toBe(404)
})

test.each(['/', '/rooms/', '/rooms/a/b', '/rooms/%E4%BC%9A'])('refuses a socket at %s', async (path) => {
  const socket = open(await start(), `${path}?schema=${SCHEMA_VERSION}`)
  const error = await new Promise<Error>((resolve) => socket.once('error', resolve))
  expect(error.message).toContain('404')
  expect(server.roomCount).toBe(0)
})

test.each([
  ['an older schema', `?schema=${SCHEMA_VERSION - 1}`, CloseCode.OutdatedClient],
  ['no schema', '', CloseCode.OutdatedClient],
  ['a schema that is not a number', '?schema=x', CloseCode.OutdatedClient],
  ['a newer schema than the server', `?schema=${SCHEMA_VERSION + 1}`, CloseCode.ServerBusy],
])('turns away a client with %s', async (_name, query, code) => {
  const socket = open(await start(), `/rooms/test${query}`)
  expect(await closeCode(socket)).toBe(code)
  expect(server.roomCount).toBe(0)
})

test.each([
  ['bytes that are not a message', new Uint8Array([9, 9, 9])],
  ['a broken document update', encodeMessage({ type: 'update', update: new Uint8Array([1, 1, 250]) })],
  ['an oversized presence', encodeMessage({ type: 'awareness', update: new Uint8Array(20_000) })],
])('disconnects a client that sends %s', async (_name, bytes) => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const host = await start()
  const bystander = connect(host)
  await until('the bystander is online', isOnline(bystander))

  const socket = open(host, `/rooms/test?schema=${SCHEMA_VERSION}`)
  socket.once('open', () => socket.send(bytes))
  expect(await closeCode(socket)).toBe(CloseCode.InvalidMessage)
  expect(warn).toHaveBeenCalledOnce()
  expect(bystander.getState().status).toBe('online')
  warn.mockRestore()
})

test('a message over the size limit stops the client instead of looping', async () => {
  const provider = connect(await start({ maxMessageBytes: 1_000 }))
  await until('it is online', isOnline(provider))
  provider.doc.getText('t').insert(0, 'x'.repeat(2_000))
  await until('it is refused', () => provider.getState().status === 'refused')
  expect(provider.getState().closeCode).toBe(CloseCode.MessageTooBig)
})

test('cuts off a client that stops reading, and nobody else', async () => {
  const host = await start({ maxBufferedBytes: 1024 * 1024 })
  const [writer, reader] = [connect(host), connect(host)]
  await until('both are online', () => isOnline(writer)() && isOnline(reader)())
  const statusChanges = vi.fn()
  for (const provider of [writer, reader]) provider.subscribe(statusChanges)

  // The others can see the stuck client leave, even though it reads nothing itself.
  const presence = new Awareness(new Y.Doc())
  cleanups.push(() => presence.destroy())
  // Yjs ignores the very first state of a client, which has clock 0.
  presence.setLocalState({})
  const update = encodeAwarenessUpdate(presence, [presence.clientID])
  const stuck = open(host, `/rooms/test?schema=${SCHEMA_VERSION}`)
  stuck.once('open', () => stuck.send(encodeMessage({ type: 'awareness', update })))
  const isHere = () => writer.awareness.getStates().has(presence.clientID)
  await until('the stuck client is here', isHere)
  stuck.pause()

  // One edit at a time, so that nobody else ever has more than one waiting.
  const text = writer.doc.getText('t')
  let sent = 0
  while (isHere() && sent < 100_000_000) {
    text.insert(0, 'x'.repeat(100_000))
    sent += 100_000
    await until('the reader has the edit', () => reader.doc.getText('t').length === sent)
  }
  expect(isHere()).toBe(false)
  expect(sent).toBeGreaterThan(1024 * 1024)
  expect(statusChanges).not.toHaveBeenCalled()
})

test('ends a connection that stops answering pings', async () => {
  const host = await start({ pingIntervalMs: 30 })
  const healthy = open(host, `/rooms/test?schema=${SCHEMA_VERSION}`)
  const silent = new WebSocket(`ws://${host}/rooms/test?schema=${SCHEMA_VERSION}`, { autoPong: false })
  expect(await closeCode(silent)).toBe(1006)
  expect(healthy.readyState).toBe(WebSocket.OPEN)
})

test('limits how many rooms are open at once', async () => {
  const host = await start({ maxRooms: 1 })
  await until('the first room is open', isOnline(connect(host, 'one')))
  await until('a second person joins it', isOnline(connect(host, 'one')))
  const socket = open(host, `/rooms/two?schema=${SCHEMA_VERSION}`)
  expect(await closeCode(socket)).toBe(CloseCode.ServerBusy)
})

test('keeps a room for a while after everyone leaves, then frees it', async () => {
  const host = await start({ emptyRoomTtlMs: 150 })
  const first = connect(host)
  await until('the first client is online', isOnline(first))
  first.doc.getText('t').insert(0, '議事録')
  first.disconnect()

  const second = connect(host)
  await until('the text is still there', () => second.doc.getText('t').toString() === '議事録')
  await new Promise((resolve) => setTimeout(resolve, 250))
  expect(server.roomCount).toBe(1)
  second.disconnect()
  await until('the room is freed', () => server.roomCount === 0)
})

test('a client reconnects by itself after the server restarts', async () => {
  const host = await start()
  const provider = connect(host)
  await until('it is online', isOnline(provider))
  provider.doc.getText('t').insert(0, '前')
  await server.close()
  await until('it notices', () => provider.getState().status === 'offline')
  provider.doc.getText('t').insert(1, '後')

  server = createSyncServer()
  await server.listen(Number(host.split(':')[1]), '127.0.0.1')
  await until('it is back', isOnline(provider))
  const other = connect(host)
  await until('nothing was lost', () => other.doc.getText('t').toString() === '前後')
})
