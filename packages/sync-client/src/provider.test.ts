import { CloseCode, decodeMessage, encodeMessage, type Message } from '@minutely/protocol'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness'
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

  receive(message: Message): void {
    this.onmessage?.({ data: encodeMessage(message) })
  }

  /** What a server sends to a client that has everything. */
  answer(): void {
    const update = Y.encodeStateAsUpdate(new Y.Doc())
    this.receive({ type: 'sync-step-2', update })
  }
}

const emptyState = Y.encodeStateVector(new Y.Doc())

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
  expect(provider.getState()).toMatchObject({ status: 'online', loaded: true, closeCode: null })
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
  expect(provider.getState()).toMatchObject({ status: 'refused', loaded: true, closeCode: CloseCode.OutdatedClient })
  expect(sockets()).toHaveLength(1)
})

test('no reconnect happens after disconnecting on purpose', () => {
  sockets()[0]!.onclose?.({ code: 1006 })
  provider.disconnect()
  vi.advanceTimersByTime(60_000)
  expect(sockets()).toHaveLength(1)
})

describe('saved', () => {
  const isSaved = () => provider.getState().saved
  const type = () => provider.doc.getText('t').insert(0, 'x')

  test('is about every edit, not just some of them', () => {
    const socket = sockets()[0]!
    socket.receive({ type: 'sync-step-1', stateVector: emptyState })
    type()
    type()
    expect(isSaved()).toBe(false)
    socket.receive({ type: 'saved', count: 2 })
    expect(isSaved()).toBe(false)
    socket.receive({ type: 'saved', count: 3 })
    expect(isSaved()).toBe(true)
  })

  test('covers deleting, which the version numbers in Yjs do not show', () => {
    const socket = sockets()[0]!
    type()
    socket.receive({ type: 'sync-step-1', stateVector: Y.encodeStateVector(provider.doc) })
    socket.receive({ type: 'saved', count: 2 })
    expect(isSaved()).toBe(true)
    provider.doc.getText('t').delete(0, 1)
    expect(isSaved()).toBe(false)
  })

  test('has to be earned again after a disconnect with unsaved edits', () => {
    sockets()[0]!.receive({ type: 'sync-step-1', stateVector: emptyState })
    type()
    sockets()[0]!.onclose?.({ code: 1006 })
    vi.advanceTimersByTime(1_000)
    const socket = sockets()[1]!
    socket.answer()

    // Typed before the server has asked for the offline edits. Saving this one alone is not enough.
    type()
    socket.receive({ type: 'saved', count: 1 })
    expect(isSaved()).toBe(false)
    socket.receive({ type: 'sync-step-1', stateVector: emptyState })
    socket.receive({ type: 'saved', count: 2 })
    expect(isSaved()).toBe(true)
  })
})

describe('while held', () => {
  const other = new Y.Doc()
  other.getText('t').insert(0, 'theirs')
  const theirs = Y.encodeStateAsUpdate(other)
  const text = () => provider.doc.getText('t')

  /** Presence of someone else, as the server would pass it on. */
  function presence(name: string): Message {
    const awareness = new Awareness(new Y.Doc())
    awareness.setLocalState({ name })
    const update = encodeAwarenessUpdate(awareness, [awareness.clientID])
    awareness.destroy()
    return { type: 'awareness', update }
  }
  const names = () => [...provider.awareness.getStates().values()].map(({ name }) => name as string).filter(Boolean)

  test('edits wait in both directions, and then all arrive', () => {
    const socket = sockets()[0]!
    socket.sent = []
    provider.hold()
    socket.receive({ type: 'update', update: theirs })
    text().insert(0, 'ka')
    text().delete(0, 2)
    text().insert(0, 'mine')
    expect(text().toString()).toBe('mine')
    expect(socket.sent).toEqual([])
    expect(provider.getState().saved).toBe(false)

    provider.release()
    expect(text().toString()).toMatch(/^(minetheirs|theirsmine)$/)
    expect(socket.sent).toEqual(['update'])
    text().insert(0, 'later')
    expect(socket.sent).toEqual(['update', 'update'])
  })

  test('edits made between theirs go out with ours', () => {
    const socket = sockets()[0]!
    socket.sent = []
    provider.hold()
    socket.receive({ type: 'update', update: theirs })
    socket.receive(presence('Sato'))
    let calls = 0
    provider.release(() => {
      calls += 1
      text().insert(0, 'x')
    })
    expect(calls).toBe(2)
    expect(socket.sent).toEqual(['update'])
  })

  test('a reconnect waits too, but the page already shows it is online', () => {
    provider.hold()
    text().insert(0, 'mine')
    vi.advanceTimersByTime(60_000)
    expect(provider.getState().status).toBe('offline')
    vi.advanceTimersByTime(1_000)
    const socket = sockets()[1]!
    socket.receive({ type: 'sync-step-1', stateVector: emptyState })
    socket.receive({ type: 'sync-step-2', update: theirs })
    expect(provider.getState()).toMatchObject({ status: 'online', saved: false })
    expect(text().toString()).toBe('mine')
    expect(socket.sent).not.toContain('sync-step-2')

    provider.release()
    expect(text().toString()).toMatch(/theirs/)
    expect(socket.sent).toContain('sync-step-2')
  })

  test('people stay, however long it takes', () => {
    // Yjs does not use the simulated clock for this, so the last sign of life is moved back.
    const passMinute = () => {
      for (const meta of provider.awareness.meta.values()) meta.lastUpdated -= 60_000
      vi.advanceTimersByTime(4_000)
    }
    sockets()[0]!.receive(presence('Sato'))
    provider.hold()
    passMinute()
    expect(names()).toEqual(['Sato'])
    provider.release()
    expect(names()).toEqual(['Sato'])
    passMinute()
    expect(names()).toEqual([])
  })
})

test('a viewer sends no changes', () => {
  const socket = sockets()[0]!
  socket.receive({ type: 'access', access: { role: 'view', linkRole: 'view' } })
  socket.sent = []
  socket.receive({ type: 'sync-step-1', stateVector: emptyState })
  provider.doc.getText('t').insert(0, 'x')
  expect(socket.sent).toEqual([])
})

test('nothing is sent before the sign-in, and a failed sign-in is tried again', async () => {
  const getToken = vi.fn(async () => 'token').mockRejectedValueOnce(new Error('offline'))
  const signedIn = new SyncProvider({
    url: 'ws://test',
    room: 'test',
    doc: new Y.Doc(),
    getToken,
    WebSocket: QuietSocket as unknown as typeof WebSocket,
  })
  const before = sockets().length
  signedIn.connect()
  signedIn.doc.getText('t').insert(0, 'x')
  await vi.advanceTimersByTimeAsync(1_000)

  const [first, second] = sockets().slice(before) as [QuietSocket, QuietSocket]
  expect(first.sent).toEqual([])
  expect(second.sent.slice(0, 2)).toEqual(['sign-in', 'sync-step-1'])
  expect(getToken).toHaveBeenCalledTimes(2)
  signedIn.destroy()
})
