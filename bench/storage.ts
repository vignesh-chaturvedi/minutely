/**
 * Saves a document of more than 2 MiB and reads it back, as when a room opens.
 * The document is a long meeting with a long editing history on top.
 */
import { FirestoreStore } from '@minutely/sync/storage'
import { MAX_BLOB_BYTES } from '@minutely/sync/storage/store'
import { TRANSCRIPT_FIELD } from '@minutely/transcript/document'
import { initializeApp } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import * as Y from 'yjs'
import { percentile, round, saveResult } from './results.ts'

const LOADS = 50
const GOAL_BYTES = 2 * 1024 * 1024
const SENTENCE = '次の議題に進みます。来週の公開に向けて、残っている作業を確認しましょう。'

const doc = new Y.Doc()
const blocks = doc.getXmlFragment(TRANSCRIPT_FIELD)
while (Y.encodeStateAsUpdate(doc).length < GOAL_BYTES * 1.1) {
  doc.transact(() => {
    for (let i = 0; i < 1_000; i += 1) {
      const paragraph = new Y.XmlElement('segment')
      const text = new Y.XmlText(SENTENCE)
      paragraph.insert(0, [text])
      blocks.push([paragraph])
      // A correction in the middle splits the sentence, as real editing does.
      text.delete(5, 2)
      text.insert(5, `${i}`)
    }
  })
}

const firestore = getFirestore(initializeApp({ projectId: process.env.GCLOUD_PROJECT }))
const store = new FirestoreStore(firestore)
const empty = Y.encodeStateAsUpdate(new Y.Doc())
const id = await store.create({ title: 'storage', ownerUid: 'bench', linkRole: 'none', document: empty })
const document = Y.encodeStateAsUpdate(doc)
await (await store.open(id))!.log.compact(document)

const pieces = await firestore.collection(`transcripts/${id}/snapshots`).get()
const largest = Math.max(...pieces.docs.map((piece) => (piece.get('data') as Buffer).length))

const readMs: number[] = []
const openMs: number[] = []
for (let i = 0; i < LOADS; i += 1) {
  const start = performance.now()
  const { updates } = (await store.open(id))!
  const read = performance.now()
  const loaded = new Y.Doc()
  for (const update of updates) Y.applyUpdate(loaded, update)
  openMs.push(performance.now() - start)
  readMs.push(read - start)
  if (!Buffer.from(Y.encodeStateAsUpdate(loaded)).equals(document)) throw new Error('the document came back different')
  loaded.destroy()
}
readMs.sort((a, b) => a - b)
openMs.sort((a, b) => a - b)

const result = {
  documentBytes: document.length,
  paragraphs: blocks.length,
  pieces: pieces.size,
  largestPieceBytes: largest,
  loads: LOADS,
  readMs: { p50: round(percentile(readMs, 0.5)), p95: round(percentile(readMs, 0.95)) },
  readAndBuildMs: { p50: round(percentile(openMs, 0.5)), p95: round(percentile(openMs, 0.95)) },
}
console.log(result)
if (document.length < GOAL_BYTES) throw new Error('the document is too small')
if (largest > MAX_BLOB_BYTES) throw new Error('a piece is too large')
saveResult('storage', result)
process.exit()
