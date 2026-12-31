import { CloseCode, decodeMessage, encodeMessage } from '@minutely/protocol'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { SyncProvider } from './provider.ts'

/** A connection that opens and then does only what the test tells it to. */
class QuietSocket {
  static readonly OPEN = 1
  static opened: QuietSocket[] = []
  readyState = 1
  sent: string[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: Uint8Array }) => void) | null = null
  onclose: ((event: { code: number }) => void) | null = null

  constructor() {
    QuietSocket.opened.push(this)
    setTimeout(() => this.onopen?.())
  }

  send(data: Uint8Array): void {
    this.sent.push(decodeMessage(data).type)
  }

  close(): void {
    this.readyState = 3
  }

  /** What a server sends to a client that has everything. */
  answer(): void {
    const update = Y.encodeStateAsUpdate(new Y.Doc())
    this.onmessage?.({ data: encodeMessage({ type: 'sync-step-2', update }) })
  }
}

let provider: SyncProvider
const sockets = () => QuietSocket.opened

beforeEach(() => {
  vi.useFakeTimers()
  QuietSocket.opened = []
  provider = new SyncProvider({
    url: 'ws://test',
    room: 'test',
    doc: new Y.Doc(),
    WebSocket: QuietSocket as unknown as typeof WebSocket,
  })
  provider.connect()
  vi.advanceTimersByTime(1)
  sockets()[0]!.answer()
})

afterEach(() => {
  provider.destroy()
  vi.useRealTimers()
})

test('a silent connection is asked once, then replaced', () => {
  expect(provider.getState()).toEqual({ status: 'online', loaded: true, closeCode: null })
  sockets()[0]!.sent = []
  vi.advanceTimersByTime(40_000)
  expect(sockets()[0]!.sent).toEqual(['sync-step-1'])
  expect(sockets()).toHaveLength(1)

  vi.advanceTimersByTime(20_000)
  expect(provider.getState()).toMatchObject({ status: 'offline', loaded: true })
  vi.advanceTimersByTime(1_000)
  expect(sockets()).toHaveLength(2)
  sockets()[1]!.answer()
  expect(provider.getState().status).toBe('online')
})

test('a connection that answers is kept', () => {
  for (let i = 0; i < 10; i += 1) {
    vi.advanceTimersByTime(40_000)
    sockets()[0]!.answer()
  }
  expect(sockets()).toHaveLength(1)
})

test('a refusal is final', () => {
  sockets()[0]!.onclose?.({ code: CloseCode.OutdatedClient })
  vi.advanceTimersByTime(60_000)
  expect(provider.getState()).toEqual({ status: 'refused', loaded: true, closeCode: CloseCode.OutdatedClient })
  expect(sockets()).toHaveLength(1)
})

test('no reconnect happens after disconnecting on purpose', () => {
  sockets()[0]!.onclose?.({ code: 1006 })
  provider.disconnect()
  vi.advanceTimersByTime(60_000)
  expect(sockets()).toHaveLength(1)
})
