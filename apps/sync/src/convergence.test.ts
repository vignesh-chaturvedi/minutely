import { SyncProvider } from '@minutely/sync-client'
import { encodeTranscript, TRANSCRIPT_FIELD } from '@minutely/transcript/document'
import { sampleTranscript } from '@minutely/transcript/sample'
import * as fc from 'fast-check'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { Room, type Saves } from './room.ts'
import { SimulatedNetwork } from './simulated-network.ts'

const RUNS = 1_000
const CLIENTS = 3
const sample = encodeTranscript(sampleTranscript)

/** Saving is tested elsewhere. Here everything is safe at once. */
const saves: Saves = { whenSaved: (_key, callback) => callback(), forget() {} }

function openRoom(document?: Uint8Array): Room {
  const doc = new Y.Doc()
  if (document) Y.applyUpdate(doc, document)
  return new Room(doc, saves)
}

type Action =
  | { type: 'insert'; block: number; at: number; text: string }
  | { type: 'delete'; block: number; at: number; length: number }
  | { type: 'split'; block: number; at: number }
  | { type: 'remove'; block: number }
  | { type: 'cut' }
  | { type: 'restore' }

const anywhere = fc.nat({ max: 10_000 })
const action: fc.Arbitrary<Action> = fc.oneof(
  { weight: 6, arbitrary: fc.record({ type: fc.constant('insert' as const), block: anywhere, at: anywhere, text: fc.constantFrom('あ', '会議', 'です。', 'ok ', '👍') }) },
  { weight: 3, arbitrary: fc.record({ type: fc.constant('delete' as const), block: anywhere, at: anywhere, length: fc.integer({ min: 1, max: 12 }) }) },
  { weight: 2, arbitrary: fc.record({ type: fc.constant('split' as const), block: anywhere, at: anywhere }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant('remove' as const), block: anywhere }) },
  { weight: 2, arbitrary: fc.record({ type: fc.constant('cut' as const) }) },
  { weight: 2, arbitrary: fc.record({ type: fc.constant('restore' as const) }) },
)
const steps = fc.array(
  fc.record({ client: fc.nat({ max: CLIENTS - 1 }), action, waitMs: fc.nat({ max: 400 }) }),
  { minLength: 20, maxLength: 60 },
)

/** Moves a position out of the middle of an emoji, where no caret can be. Half an emoji is not valid text. */
function betweenCharacters(text: string, index: number): number {
  return /[\uDC00-\uDFFF]/.test(text.charAt(index)) ? index - 1 : index
}

/** Applies an edit the way the editor does: whole paragraphs, with text inside. */
function edit(doc: Y.Doc, change: Action): void {
  if (change.type === 'cut' || change.type === 'restore') return
  const blocks = doc.getXmlFragment(TRANSCRIPT_FIELD)
  if (blocks.length === 0) return
  const index = change.block % blocks.length
  if (change.type === 'remove') return blocks.delete(index, 1)

  const text = (blocks.get(index) as Y.XmlElement).get(0) as Y.XmlText
  const content = text.toString()
  const at = betweenCharacters(content, change.at % (content.length + 1))
  const rest = content.length - at
  if (change.type === 'insert') return text.insert(at, change.text)
  if (change.type === 'delete') {
    const end = betweenCharacters(content, Math.min(at + change.length, content.length))
    return text.delete(at, end - at)
  }
  doc.transact(() => {
    const tail = content.slice(at)
    text.delete(at, rest)
    const paragraph = new Y.XmlElement('segment')
    paragraph.insert(0, [new Y.XmlText(tail)])
    blocks.insert(index + 1, [paragraph])
  })
}

const contentOf = (doc: Y.Doc) => doc.getXmlFragment(TRANSCRIPT_FIELD).toString()

/** A small seeded generator, so that a failing run can be repeated exactly. */
function randomFrom(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

test(`${RUNS} random runs with delays, repeats and disconnects all converge`, { timeout: 120_000 }, async () => {
  const totals = { delivered: 0, repeated: 0, lost: 0, cuts: 0 }
  let converged = 0

  await fc.assert(
    fc.property(steps, fc.integer(), (script, seed) => {
      const random = randomFrom(seed)
      const room = openRoom(sample)
      const network = new SimulatedNetwork(room, random)
      const localUpdates: Uint8Array[] = [sample]

      const people = Array.from({ length: CLIENTS }, (_, index) => {
        const doc = new Y.Doc()
        doc.clientID = 100 + index
        const name = `client-${index}`
        const provider = new SyncProvider({ url: '', room: 'test', doc, random, WebSocket: network.socketFor(name) })
        provider.awareness.setLocalStateField('user', { name })
        doc.on('update', (update: Uint8Array, origin: unknown) => {
          if (origin !== provider) localUpdates.push(update)
        })
        provider.connect()
        return { name, doc, provider }
      })
      vi.advanceTimersByTime(2_000)

      for (const { client, action: change, waitMs } of script) {
        const person = people[client]!
        if (change.type === 'cut') network.cut(person.name)
        else if (change.type === 'restore') network.restore(person.name)
        else edit(person.doc, change)
        vi.advanceTimersByTime(waitMs)
      }
      for (const { name } of people) network.restore(name)
      vi.advanceTimersByTime(60_000)

      // What every edit adds up to, worked out without any network.
      const expected = new Y.Doc()
      Y.applyUpdate(expected, Y.mergeUpdates(localUpdates))
      const everyone = people.map(({ doc }) => doc.clientID).sort()
      for (const { doc, provider } of people) {
        expect(provider.getState().status).toBe('online')
        expect(contentOf(doc)).toBe(contentOf(expected))
        expect(Y.encodeStateVector(doc)).toEqual(Y.encodeStateVector(expected))
        expect([...provider.awareness.getStates().keys()].sort()).toEqual(everyone)
      }
      expect(contentOf(room.doc)).toBe(contentOf(expected))

      for (const { provider, doc } of people) {
        provider.destroy()
        doc.destroy()
      }
      room.destroy()
      expected.destroy()
      vi.clearAllTimers()
      for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] += network.counts[key]
      converged += 1
    }),
    { numRuns: RUNS },
  )

  console.log(`${converged} of ${RUNS} runs converged:`, totals)
  expect(converged).toBe(RUNS)
  // The network really was bad.
  expect(Math.min(totals.repeated, totals.lost, totals.cuts)).toBeGreaterThan(RUNS)
})

test('a client that reconnects never disappears for the others', () => {
  const room = openRoom()
  // Every delay is 90% of its maximum. The new connection is then open after about a
  // second, and the server notices the end of the old one after 2.7 seconds.
  const random = () => 0.9
  const network = new SimulatedNetwork(room, random)
  const [mover, watcher] = ['mover', 'watcher'].map((name) => {
    const provider = new SyncProvider({ url: '', room: 'test', doc: new Y.Doc(), random, WebSocket: network.socketFor(name) })
    provider.connect()
    return provider
  }) as [SyncProvider, SyncProvider]
  vi.advanceTimersByTime(2_000)

  const id = mover.doc.clientID
  const removals = vi.fn()
  watcher.awareness.on('change', ({ removed }: { removed: number[] }) => removed.includes(id) && removals())
  network.cut('mover')
  network.restore('mover')
  vi.advanceTimersByTime(30_000)

  expect(mover.getState().status).toBe('online')
  expect(watcher.awareness.getStates().has(id)).toBe(true)
  expect(removals).not.toHaveBeenCalled()
  mover.destroy()
  watcher.destroy()
  room.destroy()
})
