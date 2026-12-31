/**
 * Our client and server against the official Yjs ones, in every combination.
 * If these pass, "standard Yjs protocol" is a tested claim.
 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer, type AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import { SCHEMA_VERSION } from '@minutely/protocol'
import { SyncProvider } from '@minutely/sync-client'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'
import type { Awareness } from 'y-protocols/awareness'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'
import { createSyncServer } from './server.ts'
import { SignedInWebSocket, testOptions, until } from './testing.ts'

interface Client {
  doc: Y.Doc
  awareness: Awareness
  isSynced(): boolean
  connect(): void
  disconnect(): void
  destroy(): void
}

const clients = {
  ours(url: string, room: string): Client {
    const doc = new Y.Doc()
    const provider = new SyncProvider({ url, room, doc, getToken: async () => 'someone' })
    return {
      doc,
      awareness: provider.awareness,
      isSynced: () => provider.getState().status === 'online',
      connect: () => provider.connect(),
      disconnect: () => provider.disconnect(),
      destroy: () => provider.destroy(),
    }
  },
  official(url: string, room: string): Client {
    const doc = new Y.Doc()
    const provider = new WebsocketProvider(`${url}/rooms`, room, doc, {
      connect: false,
      // Otherwise two clients in one process would talk without the server.
      disableBc: true,
      params: { schema: String(SCHEMA_VERSION) },
      WebSocketPolyfill: SignedInWebSocket as unknown as typeof WebSocket,
    })
    // Our server also tells clients what they may do and what is saved.
    for (const type of [101, 102]) provider.messageHandlers[type] = () => {}
    return {
      doc,
      awareness: provider.awareness,
      isSynced: () => provider.synced,
      connect: () => provider.connect(),
      disconnect: () => provider.disconnect(),
      destroy: () => provider.destroy(),
    }
  },
}

const servers = {
  async ours() {
    const server = createSyncServer(testOptions())
    const port = await server.listen(0, '127.0.0.1')
    return { url: `ws://127.0.0.1:${port}`, stop: () => server.close() }
  },
  async official() {
    const probe = createServer().listen(0, '127.0.0.1')
    await once(probe, 'listening')
    const { port } = probe.address() as AddressInfo
    probe.close()
    await once(probe, 'close')

    // Version 2 of y-websocket is the last one that includes the server.
    const utils = import.meta.resolve('y-websocket-2/bin/utils')
    const child = spawn(process.execPath, [fileURLToPath(new URL('./server.cjs', utils))], {
      env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    const exited = once(child, 'exit').then(([code]) => {
      throw new Error(`the official server stopped with code ${code}`)
    })
    await Promise.race([once(child.stdout, 'data'), exited])
    exited.catch(() => {})
    return {
      url: `ws://127.0.0.1:${port}`,
      stop: async () => {
        child.kill()
        await once(child, 'exit')
      },
    }
  },
}

type Kind = 'ours' | 'official'
const combinations: { server: Kind; first: Kind; second: Kind }[] = [
  { server: 'ours', first: 'official', second: 'official' },
  { server: 'ours', first: 'official', second: 'ours' },
  { server: 'ours', first: 'ours', second: 'ours' },
  { server: 'official', first: 'ours', second: 'ours' },
  { server: 'official', first: 'ours', second: 'official' },
]

describe.each(combinations)('$server server, $first and $second client', (kinds) => {
  let url: string
  let stop: () => Promise<void>
  let rooms = 0
  let open: Client[] = []

  beforeAll(async () => ({ url, stop } = await servers[kinds.server]()))
  afterAll(() => stop())
  afterEach(() => {
    for (const client of open.splice(0)) client.destroy()
  })

  async function pair(): Promise<[Client, Client]> {
    rooms += 1
    const first = clients[kinds.first](url, `room-${rooms}`)
    const second = clients[kinds.second](url, `room-${rooms}`)
    open = [first, second]
    first.connect()
    await until('the first client is in sync', first.isSynced)
    return [first, second]
  }

  const textOf = (client: Client) => client.doc.getText('t').toString()
  const nameOf = (viewer: Client, person: Client) =>
    viewer.awareness.getStates().get(person.doc.clientID)?.user?.name as string | undefined

  test('a client that joins late gets the whole document', async () => {
    const [first, second] = await pair()
    const text = '会議の文字起こし。'.repeat(6_000)
    first.doc.getText('t').insert(0, text)
    second.connect()
    await until('the second client has it', () => textOf(second) === text)
  })

  test('edits travel both ways', async () => {
    const [first, second] = await pair()
    second.connect()
    await until('the second client is in sync', second.isSynced)
    first.doc.getText('t').insert(0, 'あ')
    await until('the second sees the first edit', () => textOf(second) === 'あ')
    second.doc.getText('t').insert(1, 'い')
    await until('the first sees the second edit', () => textOf(first) === 'あい')
    first.doc.getText('t').delete(0, 1)
    await until('the second sees the deletion', () => textOf(second) === 'い')
  })

  test('edits made while disconnected merge on both sides', async () => {
    const [first, second] = await pair()
    second.connect()
    first.doc.getText('t').insert(0, '--')
    await until('both start equal', () => textOf(second) === '--')
    first.disconnect()
    second.disconnect()
    first.doc.getText('t').insert(0, '朝')
    second.doc.getText('t').insert(2, '夜')
    first.connect()
    second.connect()
    await until('both have both edits', () => textOf(first) === '朝--夜' && textOf(second) === '朝--夜')
  })

  test('presence appears, updates and goes away', async () => {
    const [first, second] = await pair()
    first.awareness.setLocalStateField('user', { name: '佐藤' })
    second.awareness.setLocalStateField('user', { name: '田中' })
    second.connect()
    await until('both see each other', () => nameOf(first, second) === '田中' && nameOf(second, first) === '佐藤')
    first.awareness.setLocalStateField('user', { name: '鈴木' })
    await until('the new name arrives', () => nameOf(second, first) === '鈴木')
    second.disconnect()
    await until('the second client is gone', () => nameOf(first, second) === undefined)
    expect(first.awareness.getLocalState()?.user.name).toBe('鈴木')
  })
})
