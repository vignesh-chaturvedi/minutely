/**
 * Four people typing without a pause for ten minutes. Counts what that costs in
 * Firestore, by watching everything the server sends to it. Takes the full ten
 * minutes, because a compaction happens only about every seven.
 */
import { setTimeout as sleep } from 'node:timers/promises'
import { createSyncServer } from '@minutely/sync/server'
import { FirestoreStore } from '@minutely/sync/storage'
import { createSample, testOptions } from '@minutely/sync/testing'
import { SyncProvider } from '@minutely/sync-client'
import { encodeTranscript, TRANSCRIPT_FIELD } from '@minutely/transcript/document'
import { sampleTranscript } from '@minutely/transcript/sample'
import { initializeApp } from 'firebase-admin/app'
import { getFirestore, WriteBatch } from 'firebase-admin/firestore'
import * as Y from 'yjs'
import { saveResult } from './results.ts'

const PEOPLE = 4
const MINUTES = 10
/** About five characters a second each, which is fast. */
const KEY_INTERVAL_MS = 200
const GOAL_PER_HOUR = 1_800

const store = new FirestoreStore(getFirestore(initializeApp({ projectId: process.env.GCLOUD_PROJECT })))
const template = { title: sampleTranscript.title, document: encodeTranscript(sampleTranscript) }
const server = createSyncServer({ ...testOptions(), store, template })
const port = await server.listen(0, '127.0.0.1')
const room = await createSample(`http://127.0.0.1:${port}`, 'owner')

const counts = { logEntries: 0, snapshotWrites: 0, deletes: 0, compactions: 0 }
interface Operation {
  docPath: string
  op(): { delete?: string | null }
}
const prototype = WriteBatch.prototype as unknown as { _ops: Operation[]; _commit(...args: unknown[]): unknown }
const commit = prototype._commit
prototype._commit = function (this: typeof prototype, ...args) {
  for (const { docPath, op } of this._ops) {
    if (op().delete) counts.deletes += 1
    else if (docPath.includes('/updates/')) counts.logEntries += 1
    else {
      counts.snapshotWrites += 1
      if (!docPath.includes('/snapshots/')) counts.compactions += 1
    }
  }
  return commit.apply(this, args)
}

const people = Array.from({ length: PEOPLE }, (_, index) => {
  const doc = new Y.Doc()
  const provider = new SyncProvider({
    url: `ws://127.0.0.1:${port}`,
    room,
    doc,
    getToken: async () => `person-${index}`,
  })
  provider.connect()
  return { doc, provider }
})
while (!people.every(({ provider }) => provider.getState().status === 'online')) await sleep(20)

const start = performance.now()
const end = start + MINUTES * 60_000
let keys = 0
await Promise.all(
  people.map(async ({ doc }, index) => {
    const paragraph = doc.getXmlFragment(TRANSCRIPT_FIELD).get(index * 2 + 1) as Y.XmlElement
    const text = paragraph.get(0) as Y.XmlText
    while (performance.now() < end) {
      text.insert(text.length, '話')
      keys += 1
      await sleep(KEY_INTERVAL_MS)
    }
  }),
)
const hours = (performance.now() - start) / 3_600_000
while (!people.every(({ provider }) => provider.getState().saved)) await sleep(20)

const perHour = (count: number) => Math.round(count / hours)
const result = {
  people: PEOPLE,
  minutes: MINUTES,
  keysTyped: keys,
  ...counts,
  perHour: { logEntries: perHour(counts.logEntries), snapshotWrites: perHour(counts.snapshotWrites), deletes: perHour(counts.deletes) },
}
console.log(result)
if (counts.compactions === 0) throw new Error('nothing was compacted, so this did not measure everything')
if (result.perHour.logEntries > GOAL_PER_HOUR) throw new Error(`more than ${GOAL_PER_HOUR} log entries an hour`)
saveResult('writes', result)
process.exit()
