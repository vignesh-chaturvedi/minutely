/**
 * Twenty people in one transcript, each making one edit a second. Measures how
 * long an edit takes to reach every other person, on one computer.
 *
 * The server is a separate process and saves to the Firestore emulator. All
 * clients share this one, so the numbers include the time 20 documents need to
 * apply each edit one after another.
 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { createSample, guestToken } from '@minutely/sync/testing'
import { SyncProvider } from '@minutely/sync-client'
import { TRANSCRIPT_FIELD } from '@minutely/transcript/document'
import * as Y from 'yjs'
import { percentile, round, saveResult } from './results.ts'

const CLIENTS = 20
const SECONDS = 30
const PORT = 1236
const GOAL_P95_MS = 50

const server = spawn(process.execPath, [new URL('../apps/sync/src/main.ts', import.meta.url).pathname], {
  env: { ...process.env, PORT: String(PORT), FIREBASE_PROJECT_ID: process.env.GCLOUD_PROJECT },
  stdio: ['ignore', 'pipe', 'inherit'],
})
await once(server.stdout, 'data')

const token = await guestToken()
const room = await createSample(`http://localhost:${PORT}`, token)

const sentAt = new Map<string, number>()
const deliveries: number[] = []

const clients = Array.from({ length: CLIENTS }, () => {
  const doc = new Y.Doc()
  const provider = new SyncProvider({ url: `ws://localhost:${PORT}`, room, doc, getToken: async () => token })
  // An edit is known by its author and the author's clock right after making it.
  doc.on('afterTransaction', ({ beforeState, afterState }: Y.Transaction) => {
    const now = performance.now()
    for (const [author, clock] of afterState) {
      if (author === doc.clientID || beforeState.get(author) === clock) continue
      const sent = sentAt.get(`${author}:${clock}`)
      if (sent !== undefined) deliveries.push(now - sent)
    }
  })
  provider.connect()
  return { doc, provider }
})
while (!clients.every(({ provider }) => provider.getState().status === 'online')) await sleep(20)

function edit(doc: Y.Doc): void {
  const blocks = doc.getXmlFragment(TRANSCRIPT_FIELD)
  const block = blocks.get(Math.floor(Math.random() * blocks.length)) as Y.XmlElement
  const text = block.get(0) as Y.XmlText
  const start = performance.now()
  text.insert(Math.floor(Math.random() * (text.length + 1)), '会議')
  sentAt.set(`${doc.clientID}:${Y.getState(doc.store, doc.clientID)}`, start)
}

await Promise.all(
  clients.map(async ({ doc }) => {
    await sleep(Math.random() * 1_000)
    for (let i = 0; i < SECONDS; i += 1) {
      edit(doc)
      await sleep(1_000)
    }
  }),
)
await sleep(500)

const texts = new Set(clients.map(({ doc }) => doc.getXmlFragment(TRANSCRIPT_FIELD).toString()))
for (const { doc, provider } of clients) {
  provider.destroy()
  doc.destroy()
}

const edits = CLIENTS * SECONDS
const expected = edits * (CLIENTS - 1)
deliveries.sort((a, b) => a - b)
const result = {
  clients: CLIENTS,
  editsPerSecondEach: 1,
  seconds: SECONDS,
  edits,
  deliveries: deliveries.length,
  deliveryMs: {
    p50: round(percentile(deliveries, 0.5)),
    p95: round(percentile(deliveries, 0.95)),
    max: round(percentile(deliveries, 1)),
  },
}
console.log(result)
server.kill()

if (deliveries.length !== expected) throw new Error(`expected ${expected} deliveries`)
if (texts.size !== 1) throw new Error('the clients ended with different texts')
if (result.deliveryMs.p95 > GOAL_P95_MS) throw new Error(`p95 is over ${GOAL_P95_MS} ms`)
saveResult('load', result)
