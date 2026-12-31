import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { SyncProvider } from '@minutely/sync-client'
import { deleteApp, initializeApp } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import { afterAll, expect, test } from 'vitest'
import * as Y from 'yjs'
import { FirestoreStore } from './storage/firestore-store.ts'
import { until } from './testing.ts'

const KILLS = 100
const LANES = 10

const app = initializeApp({ projectId: process.env.GCLOUD_PROJECT }, 'kill-test')
const firestore = getFirestore(app)
const store = new FirestoreStore(firestore)
afterAll(() => deleteApp(app))

const totals = { kills: 0, saved: 0, lost: 0, withUnsavedEdits: 0, duringCompaction: 0 }

async function readText(id: string): Promise<string> {
  const doc = new Y.Doc()
  for (const update of (await store.open(id))!.updates) Y.applyUpdate(doc, update)
  return doc.getText('t').toString()
}

/** Types into a running server, kills it at a random moment, and checks what is left. */
async function killOnce(id: string, run: string): Promise<void> {
  const server = spawn(process.execPath, [fileURLToPath(new URL('./kill.server.ts', import.meta.url))], {
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const [port] = (await once(server.stdout, 'data')) as [Buffer]
  const doc = new Y.Doc()
  const text = doc.getText('t')
  const url = `ws://127.0.0.1:${String(port).trim()}`
  const provider = new SyncProvider({ url, room: id, doc, getToken: async () => 'sato' })
  provider.connect()
  await until('the page is online', () => provider.getState().status === 'online', 20_000)

  /** Every mark this run touched, and whether it should be there. Copied when the page says "saved". */
  const wanted = new Map<string, boolean>()
  let saved = new Map<string, boolean>()
  provider.subscribe(() => {
    if (provider.getState().saved) saved = new Map(wanted)
  })

  let isAlive = true
  const killed = sleep(Math.random() * 700).then(async () => {
    isAlive = false
    server.kill('SIGKILL')
    await once(server, 'exit')
  })
  for (let edit = 0; isAlive; edit += 1) {
    const present = text.toString().match(/\[[^\]]+\]/g) ?? []
    if (Math.random() < 0.3 && present.length > 0) {
      const mark = present[Math.floor(Math.random() * present.length)]!
      text.delete(text.toString().indexOf(mark), mark.length)
      wanted.set(mark, false)
    } else {
      const mark = `[${run}.${edit}]`
      text.insert(0, mark)
      wanted.set(mark, true)
    }
    await sleep(Math.random() * 60)
  }
  await killed
  const hadUnsaved = !provider.getState().saved
  // The page is gone too, so nobody can send the edits again.
  provider.destroy()

  const after = await readText(id)
  for (const [mark, isWanted] of saved) {
    // A newer edit that was not confirmed may or may not have arrived.
    if (wanted.get(mark) !== isWanted) continue
    totals.saved += 1
    if (after.includes(mark) !== isWanted) totals.lost += 1
  }
  totals.kills += 1
  if (hadUnsaved) totals.withUnsavedEdits += 1

  // Leftovers of a compaction: pieces of a snapshot not in use, or log entries it already covers.
  const transcript = firestore.doc(`transcripts/${id}`)
  const [fields, pieces, updates] = await Promise.all([
    transcript.get(),
    transcript.collection('snapshots').listDocuments(),
    transcript.collection('updates').listDocuments(),
  ])
  const snapshot = fields.get('snapshot') as { id: string; lastEntry: number } | null
  const isInterrupted =
    pieces.some((piece) => !snapshot || !piece.id.startsWith(snapshot.id)) ||
    updates.some((entry) => Number(entry.id) <= (snapshot?.lastEntry ?? 0))
  if (isInterrupted) totals.duringCompaction += 1
}

test(`${KILLS} kills at random moments lose nothing that was marked as saved`, { timeout: 180_000 }, async () => {
  await Promise.all(
    Array.from({ length: LANES }, async (_, lane) => {
      const document = Y.encodeStateAsUpdate(new Y.Doc())
      const id = await store.create({ title: 'kill test', ownerUid: 'sato', linkRole: 'edit', document })
      for (let run = 0; run < KILLS / LANES; run += 1) await killOnce(id, `${lane}.${run}`)
    }),
  )
  console.log('killed the server:', totals)
  expect(totals).toMatchObject({ kills: KILLS, lost: 0 })
  // The kills did hit moments that matter.
  expect(totals.saved).toBeGreaterThan(KILLS)
  expect(totals.withUnsavedEdits).toBeGreaterThan(KILLS / 10)
  expect(totals.duringCompaction).toBeGreaterThan(0)
})
