import { randomUUID } from 'node:crypto'
import { deleteApp, initializeApp } from 'firebase-admin/app'
import { getFirestore, GrpcStatus, Timestamp, WriteBatch } from 'firebase-admin/firestore'
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { FirestoreStore } from './firestore-store.ts'
import { MAX_BLOB_BYTES, type DocumentLog } from './store.ts'

const app = initializeApp({ projectId: process.env.GCLOUD_PROJECT }, 'store-test')
const firestore = getFirestore(app)
const store = new FirestoreStore(firestore)

afterAll(() => deleteApp(app))
afterEach(() => {
  vi.restoreAllMocks()
})

/** One server's copy of a transcript. It makes edits and saves them, as a room does. */
class Copy {
  readonly doc = new Y.Doc()
  readonly #edits: Uint8Array[] = []
  log!: DocumentLog

  static async open(id: string): Promise<Copy> {
    const copy = new Copy()
    const opened = await store.open(id)
    if (!opened) throw new Error('not found')
    copy.log = opened.log
    copy.#apply(opened.updates)
    copy.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== copy) copy.#edits.push(update)
    })
    return copy
  }

  get text(): string {
    return this.doc.getText('t').toString()
  }

  async write(text: string): Promise<void> {
    this.doc.getText('t').insert(0, text)
    this.#apply(await this.log.append(Y.mergeUpdates(this.#edits.splice(0))))
  }

  async compact(): Promise<void> {
    for (;;) {
      const others = await this.log.compact(Y.encodeStateAsUpdate(this.doc))
      if (others === null) return void this.#edits.splice(0)
      this.#apply(others)
    }
  }

  #apply(updates: Uint8Array[]): void {
    for (const update of updates) Y.applyUpdate(this.doc, update, this)
  }
}

let id: string
let owner: string
const reload = () => Copy.open(id)
const count = async (collection: 'updates' | 'snapshots') =>
  (await firestore.collection(`transcripts/${id}/${collection}`).get()).size

beforeEach(async () => {
  const document = Y.encodeStateAsUpdate(new Y.Doc())
  owner = randomUUID()
  id = await store.create({ title: '定例会議', ownerUid: owner, linkRole: 'edit', document })
})

type Commit = () => Promise<unknown>

/** Every write to Firestore passes through here, whichever way it was made. */
function onCommit(handle: (commit: Commit, index: number) => Promise<unknown>): void {
  const prototype = WriteBatch.prototype as unknown as { _commit(...args: unknown[]): Promise<unknown> }
  const original = prototype._commit
  let index = 0
  vi.spyOn(prototype, '_commit').mockImplementation(function (this: WriteBatch, ...args) {
    index += 1
    return handle(() => original.apply(this, args), index)
  })
}

test('a recording changes only from the expected status', async () => {
  expect(await store.details(id)).toEqual({ title: '定例会議', sharing: { ownerUid: owner, linkRole: 'edit' }, recording: null })
  expect(await store.updateRecording(id, 'transcribing', { status: 'ready' })).toBe(false)

  const recording = {
    status: 'transcribing',
    audioPath: 'audio/someone/file',
    timingPath: null,
    durationMs: null,
    startedAt: 1,
    jobId: null,
    problem: null,
  } as const
  const document = Y.encodeStateAsUpdate(new Y.Doc())
  const recorded = await store.create({ title: '録音', ownerUid: owner, linkRole: 'edit', document, recording })
  // Two servers finish at the same moment, and only one of them wins.
  const results = await Promise.all([
    store.updateRecording(recorded, 'transcribing', { status: 'ready', durationMs: 5 }),
    store.updateRecording(recorded, 'transcribing', { status: 'failed', problem: 'service' }),
  ])
  expect(results.filter(Boolean)).toHaveLength(1)
  const { recording: saved } = (await store.details(recorded))!
  expect(saved).toMatchObject({ audioPath: 'audio/someone/file', jobId: null })
  expect(saved!.status).toBe(results[0] ? 'ready' : 'failed')
  expect((await store.listOwned(owner))[0]).toMatchObject({ id: recorded, recording: { status: saved!.status } })
  expect(await store.details('nothing-here')).toBeNull()
})

test('a transcript belongs to its owner, who can change the link', async () => {
  expect(await store.listOwned(owner)).toEqual([{ id, title: '定例会議', createdAt: expect.any(String), recording: null }])
  expect(await store.setLinkRole(id, 'tanaka', 'none')).toBe('not-owner')
  expect(await store.setLinkRole(id, owner, 'view')).toBe('done')
  expect((await store.open(id))?.sharing).toEqual({ ownerUid: owner, linkRole: 'view' })
  expect(await store.open('missing')).toBeNull()
  expect(await store.setLinkRole('missing', owner, 'view')).toBe('not-found')
})

test('a document over 2 MiB comes back identical, in pieces that fit', async () => {
  const copy = await reload()
  const text = Array.from({ length: 800_000 }, (_, index) => String.fromCodePoint(0x4e00 + (index % 20_000))).join('')
  copy.doc.getText('t').insert(0, text)
  await copy.compact()
  await copy.write('追記')

  const { docs } = await firestore.collection(`transcripts/${id}/snapshots`).get()
  const sizes = docs.map((piece) => (piece.get('data') as Buffer).length)
  const total = sizes.reduce((sum, size) => sum + size)
  expect(total).toBeGreaterThan(2 * 1024 * 1024)
  expect(Math.max(...sizes)).toBeLessThanOrEqual(MAX_BLOB_BYTES)
  expect((await reload()).text).toBe(`追記${text}`)
})

describe('a crash during compaction', () => {
  test.each(['before a write', 'after a write, before its answer'])('%s leaves a readable transcript', async (moment) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let writes = 0
    for (let fatal = 1; writes >= fatal - 1; fatal += 1) {
      const copy = await reload()
      // A snapshot in two pieces, so that a crash can also come between them.
      if (copy.text === '') await copy.write('長'.repeat(MAX_BLOB_BYTES / 3)).then(() => copy.compact())
      for (const text of [`${fatal}一 `, `${fatal}二 `]) await copy.write(text)
      const expected = copy.text

      writes = 0
      onCommit(async (commit, index) => {
        if (index > fatal) throw new Error('crashed')
        writes = index
        if (index < fatal) return commit()
        if (moment.startsWith('after')) await commit()
        throw new Error('crashed')
      })
      await copy.compact().catch(() => {})
      vi.mocked((WriteBatch.prototype as unknown as { _commit: () => void })._commit).mockRestore()

      expect((await reload()).text, `crash at write ${fatal}`).toBe(expected)
      if (writes < fatal) break
    }
    // Two pieces, the switch and the clean-up. Otherwise this test missed some.
    expect(writes).toBe(4)
  })

  test('leaves nothing behind for long', async () => {
    const copy = await reload()
    await copy.write('一')
    const abandoned = firestore.doc(`transcripts/${id}/snapshots/abandoned-0`)
    await abandoned.create({ data: Buffer.from('x'), createdAt: Timestamp.fromMillis(Date.now() - 2 * 24 * 60 * 60_000) })
    const unfinished = firestore.doc(`transcripts/${id}/snapshots/unfinished-0`)
    await unfinished.create({ data: Buffer.from('x'), createdAt: Timestamp.now() })

    await copy.compact()
    expect((await abandoned.get()).exists).toBe(false)
    expect((await unfinished.get()).exists, 'another server may still be writing this').toBe(true)
    expect(await count('updates')).toBe(0)
  })
})

describe('an answer that gets lost', () => {
  const unavailable = Object.assign(new Error('unavailable'), { code: GrpcStatus.UNAVAILABLE })
  const loseAnswer = (lost: number) =>
    onCommit(async (commit, index) => {
      const result = await commit()
      if (index === lost) throw unavailable
      return result
    })

  test('does not save a change twice', async () => {
    const copy = await reload()
    copy.doc.getText('t').insert(0, '一')
    const update = Y.encodeStateAsUpdate(copy.doc)
    loseAnswer(1)
    await expect(copy.log.append(update)).rejects.toThrow('unavailable')
    expect(await copy.log.append(update)).toEqual([])
    expect(await count('updates')).toBe(2)
  })

  test('does not make a finished snapshot look like that of another server', async () => {
    const copy = await reload()
    await copy.write('一')
    loseAnswer(2)
    expect(await copy.log.compact(Y.encodeStateAsUpdate(copy.doc))).toBeNull()
    expect(await count('snapshots')).toBe(1)
    expect((await reload()).text).toBe('一')
  })
})

describe('two servers with the same transcript', () => {
  test('an old server that reuses a number freed by the new one loses nothing', async () => {
    const [old, current] = [await reload(), await reload()]
    for (const text of ['一', '二', '三']) await current.write(text)
    await current.compact()
    await old.write('旧')
    expect((await reload()).text).toHaveLength(4)

    await current.write('四')
    await current.compact()
    const reopened = await reload()
    expect([...reopened.text].sort()).toEqual([...'一二三四旧'].sort())
    await reopened.compact()
    expect(await count('updates')).toBe(0)
    expect((await reload()).text).toBe(reopened.text)
  })

  test('a clean-up that arrives twice does not remove a change that reused a number', async () => {
    const [old, current] = [await reload(), await reload()]
    await current.write('一')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    onCommit(async (commit, index) => {
      const result = await commit()
      if (index !== 3) return result
      // The clean-up is done, but its answer got lost. Before it is sent again, the old server writes.
      await old.write('旧')
      return commit()
    })
    await current.compact()
    expect([...(await reload()).text].sort()).toEqual([...'一旧'].sort())
  })

  test('nothing that was saved goes missing in 100 random overlaps', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const pick = (max: number) => Math.floor(Math.random() * max)
    const overlap = async (run: number) => {
      const document = Y.encodeStateAsUpdate(new Y.Doc())
      const room = await store.create({ title: `${run}`, ownerUid: 'sato', linkRole: 'edit', document })
      const saved: string[] = []
      const serve = async (name: string) => {
        const copy = await Copy.open(room)
        for (let step = 0; step < 12; step += 1) {
          if (pick(4) === 0) await copy.compact()
          else {
            const text = `[${name}${step}]`
            await copy.write(text)
            saved.push(text)
          }
        }
      }
      await Promise.all([serve('a'), serve('b')])
      const { text } = await Copy.open(room)
      expect(saved.filter((mark) => !text.includes(mark)), `run ${run}`).toEqual([])
      return saved.length
    }
    const lane = async (lane: number) => {
      let sum = 0
      for (let run = lane; run < 100; run += 25) sum += await overlap(run)
      return sum
    }
    const totals = await Promise.all(Array.from({ length: 25 }, (_, index) => lane(index)))
    const total = totals.reduce((sum, saved) => sum + saved)
    console.log(`${total} changes saved by two servers at once, none lost`)
  })
})
