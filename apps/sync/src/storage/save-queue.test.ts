import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { MemoryStore } from './memory-store.ts'
import { SaveQueue, type SaveQueueOptions } from './save-queue.ts'
import { MAX_BLOB_BYTES, type OpenedTranscript } from './store.ts'

let store: MemoryStore
let doc: Y.Doc
let saves: SaveQueue

const document = Y.encodeStateAsUpdate(new Y.Doc())
const sato = {}

async function open(options?: SaveQueueOptions): Promise<void> {
  store = new MemoryStore()
  store.put('t', { title: '定例会議', ownerUid: 'sato', linkRole: 'edit', document })
  doc = new Y.Doc()
  const { log } = (await store.open('t')) as OpenedTranscript
  saves = new SaveQueue(doc, log, options)
}

const type = (text = 'あ') => doc.getText('t').insert(0, text)
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

async function stored(): Promise<string> {
  const saved = new Y.Doc()
  for (const update of (await store.open('t'))!.updates) Y.applyUpdate(saved, update)
  return saved.getText('t').toString()
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

test('edits within two seconds become one write', async () => {
  await open()
  for (let i = 0; i < 5; i += 1) {
    type()
    await wait(300)
  }
  expect(store.writes.appends).toBe(0)
  await wait(500)
  expect(store.writes.appends).toBe(1)
  expect(await stored()).toBe('あああああ')
})

test('says that a change is saved only after it is', async () => {
  await open()
  const saved = vi.fn()
  saves.whenSaved(sato, saved)
  expect(saved, 'nothing to save yet').toHaveBeenCalledOnce()

  type()
  saves.whenSaved(sato, saved)
  await wait(1_999)
  expect(saved).toHaveBeenCalledOnce()
  await wait(1)
  expect(saved).toHaveBeenCalledTimes(2)
})

test('keeps trying while the database is down, and loses nothing', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  await open()
  const saved = vi.fn()
  store.isDown = true
  type('一')
  saves.whenSaved(sato, saved)
  await wait(10_000)
  type('二')
  await wait(60_000)
  expect(saved).not.toHaveBeenCalled()
  expect(errors).toHaveBeenCalled()

  store.isDown = false
  await wait(30_000)
  expect(saved).toHaveBeenCalledOnce()
  expect(await stored()).toBe('二一')
})

test('a long log becomes a snapshot', async () => {
  await open({ maxEntries: 5 })
  for (let i = 0; i < 4; i += 1) {
    type()
    await wait(2_000)
  }
  expect(store.writes).toEqual({ appends: 4, compactions: 1 })
  expect(await stored()).toBe('ああああ')
})

test('a change too large for a log entry goes into a snapshot', async () => {
  await open()
  const saved = vi.fn()
  type('x'.repeat(MAX_BLOB_BYTES + 1))
  saves.whenSaved(sato, saved)
  await wait(2_000)
  expect(store.writes).toEqual({ appends: 0, compactions: 1 })
  expect(saved).toHaveBeenCalledOnce()
  expect(await stored()).toHaveLength(MAX_BLOB_BYTES + 1)
})

test('closing saves at once and leaves a short log', async () => {
  await open()
  type()
  await wait(2_000)
  type()
  await saves.close({ compact: true })
  expect(store.writes).toEqual({ appends: 2, compactions: 1 })
  expect(await stored()).toBe('ああ')
})
