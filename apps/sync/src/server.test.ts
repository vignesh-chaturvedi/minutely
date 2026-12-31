import { once } from 'node:events'
import { CloseCode, decodeMessage, encodeMessage, SCHEMA_VERSION } from '@minutely/protocol'
import { SyncProvider } from '@minutely/sync-client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { createSyncServer, type SyncServer, type SyncServerOptions } from './server.ts'
import { MemoryStore } from './storage/memory-store.ts'
import { closeCode, SignedInWebSocket, testOptions, until } from './testing.ts'

let server: SyncServer
const cleanups: (() => void)[] = []

async function start(options?: Partial<SyncServerOptions>): Promise<string> {
  server = createSyncServer({ ...testOptions(), ...options })
  return `127.0.0.1:${await server.listen(0, '127.0.0.1')}`
}

function open(host: string, path: string): WebSocket {
  const socket = new SignedInWebSocket(`ws://${host}${path}`)
  cleanups.push(() => socket.terminate())
  return socket
}

function connect(host: string, room = 'test', person = 'someone'): SyncProvider {
  const doc = new Y.Doc()
  const provider = new SyncProvider({ url: `ws://${host}`, room, doc, getToken: async () => person })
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
  const statuses = new Set<string>()
  for (const provider of [writer, reader]) provider.subscribe(() => statuses.add(provider.getState().status))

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
  expect([...statuses]).toEqual(['online'])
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
  const { store } = testOptions()
  const host = await start({ store })
  const provider = connect(host)
  await until('it is online', isOnline(provider))
  provider.doc.getText('t').insert(0, '前')
  await server.close()
  await until('it notices', () => provider.getState().status === 'offline')
  provider.doc.getText('t').insert(1, '後')

  server = createSyncServer({ ...testOptions(), store })
  await server.listen(Number(host.split(':')[1]), '127.0.0.1')
  await until('it is back', isOnline(provider))
  const other = connect(host)
  await until('nothing was lost', () => other.doc.getText('t').toString() === '前後')
})

describe('access', () => {
  const store = () => {
    const transcripts = new MemoryStore()
    const document = Y.encodeStateAsUpdate(new Y.Doc())
    transcripts.put('test', { title: '定例会議', ownerUid: 'owner', linkRole: 'view', document })
    return transcripts
  }
  const share = (host: string, person: string, linkRole: unknown, id = 'test') =>
    fetch(`http://${host}/transcripts/${id}`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${person}` },
      body: JSON.stringify({ linkRole }),
    })
  const textOf = (provider: SyncProvider) => provider.doc.getText('t').toString()

  test('nothing a viewer sends changes the document', async () => {
    const host = await start({ store: store() })
    const owner = connect(host, 'test', 'owner')
    await until('the owner is online', isOnline(owner))
    owner.doc.getText('t').insert(0, '議事録')

    // A page that ignores its role: it sends edits in both of the ways there are.
    const forged = new Y.Doc()
    forged.getText('t').insert(0, '改ざん')
    const update = Y.encodeStateAsUpdate(forged)
    const viewer = open(host, `/rooms/test?schema=${SCHEMA_VERSION}`)
    await once(viewer, 'open')
    for (let i = 0; i < 100; i += 1) {
      viewer.send(encodeMessage({ type: i % 2 ? 'update' : 'sync-step-2', update }))
    }
    // The answer to this comes after all of them were handled.
    const answered = new Promise((resolve) => {
      viewer.on('message', (data) => decodeMessage(data as Buffer).type === 'sync-step-2' && resolve(null))
    })
    viewer.send(encodeMessage({ type: 'sync-step-1', stateVector: Y.encodeStateVector(new Y.Doc()) }))
    await answered

    const reader = connect(host, 'test', 'reader')
    await until('a new reader has the text', () => textOf(reader) !== '')
    expect(textOf(reader)).toBe('議事録')
    expect(textOf(owner)).toBe('議事録')
    expect(reader.getState().access).toEqual({ role: 'view', linkRole: 'view' })
  })

  test('a new link role applies to people who are already here', async () => {
    const host = await start({ store: store() })
    const [owner, guest] = [connect(host, 'test', 'owner'), connect(host, 'test', 'guest')]
    await until('both are online', () => isOnline(owner)() && isOnline(guest)())
    expect(guest.canEdit).toBe(false)

    expect((await share(host, 'owner', 'edit')).status).toBe(200)
    await until('the guest may edit', () => guest.canEdit)
    guest.doc.getText('t').insert(0, '追記')
    await until('the owner sees it', () => textOf(owner) === '追記')
    await until('it is saved', () => guest.getState().saved)

    expect((await share(host, 'owner', 'none')).status).toBe(200)
    await until('the guest is out', () => guest.getState().status === 'refused')
    expect(guest.getState().closeCode).toBe(CloseCode.NoAccess)
    expect(owner.getState().status).toBe('online')
  })

  test.each([
    ['someone who is not the owner', 'guest', 'edit', 'test', 403],
    ['someone who is not signed in', '', 'edit', 'test', 401],
    ['a role that does not exist', 'owner', 'admin', 'test', 400],
    ['a transcript that does not exist', 'owner', 'edit', 'other', 404],
  ])('sharing is refused for %s', async (_name, person, linkRole, id, status) => {
    const host = await start({ store: store() })
    expect((await share(host, person, linkRole, id)).status).toBe(status)
  })

  test.each([
    ['a transcript that does not exist', 'missing', 'guest', CloseCode.NotFound],
    ['a sign-in that is not valid', 'test', '', CloseCode.NotSignedIn],
  ])('a connection is refused for %s', async (_name, room, person, code) => {
    const provider = connect(await start({ store: store() }), room, person)
    await until('it is refused', () => provider.getState().status === 'refused')
    expect(provider.getState().closeCode).toBe(code)
    expect(server.roomCount).toBe(0)
  })

  test('a connection that never signs in is closed', async () => {
    const host = await start({ signInTimeoutMs: 50 })
    expect(await closeCode(new WebSocket(`ws://${host}/rooms/test?schema=${SCHEMA_VERSION}`))).toBe(CloseCode.NotSignedIn)
  })

  test('a problem with the database is worth another try', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const broken = store()
    broken.open = () => Promise.reject(new Error('no answer'))
    const socket = open(await start({ store: broken }), `/rooms/test?schema=${SCHEMA_VERSION}`)
    expect(await closeCode(socket)).toBe(CloseCode.ServerBusy)
    expect(errors).toHaveBeenCalledOnce()
    errors.mockRestore()
  })

  test('people find their own transcripts, and nobody else does', async () => {
    const host = await start({ store: store() })
    const as = (person: string) => ({ headers: { authorization: `Bearer ${person}` } })
    const created = await fetch(`http://${host}/transcripts`, { method: 'POST', ...as('sato') })
    const { id } = (await created.json()) as { id: string }
    const list = async (person: string) => (await fetch(`http://${host}/transcripts`, as(person))).json()
    expect(await list('sato')).toEqual({ transcripts: [expect.objectContaining({ id, title: '定例会議' })] })
    expect(await list('tanaka')).toEqual({ transcripts: [] })
  })
})

test('stopping the server saves what was typed a moment ago', async () => {
  const { store } = testOptions()
  const host = await start({ store })
  const provider = connect(host)
  await until('it is online', isOnline(provider))
  provider.doc.getText('t').insert(0, '直前')
  await until('it reached the server', () => server.roomCount === 1)
  const other = connect(host)
  await until('another person has it', () => other.doc.getText('t').toString() === '直前')
  await server.close()

  const saved = new Y.Doc()
  for (const update of (await store.open('test'))!.updates) Y.applyUpdate(saved, update)
  expect(saved.getText('t').toString()).toBe('直前')
})
