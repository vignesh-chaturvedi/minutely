/**
 * Types into a long transcript in a real browser, with the processor slowed down to a quarter.
 * The recording plays meanwhile, and someone else types three paragraphs below.
 *
 *   pnpm bench:typing
 *   pnpm bench:typing 6 typing-6-hours      another length, saved under another name
 *
 * A key counts as done when the browser has drawn the frame that shows it. At 60 frames a second
 * that takes up to 17 ms even if there is nothing to do.
 */
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { FirebaseIdentity } from '@minutely/sync/identity'
import { createSyncServer } from '@minutely/sync/server'
import { FirestoreStore } from '@minutely/sync/storage'
import { CloudFiles } from '@minutely/sync/storage/files'
import { createFromRecording, guestToken, toneRecording, until } from '@minutely/sync/testing'
import type { Transcriber } from '@minutely/sync/transcription/transcriber'
import { SyncProvider } from '@minutely/sync-client'
import { TRANSCRIPT_FIELD } from '@minutely/transcript/document'
import { syntheticMeeting } from '@minutely/transcript/synthetic'
import { chromium, type CDPSession, type Page } from '@playwright/test'
import { initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore } from 'firebase-admin/firestore'
import { getStorage } from 'firebase-admin/storage'
import * as Y from 'yjs'
import { percentile, round, saveResult } from './results.ts'

const [hours = '3', resultName = 'typing'] = process.argv.slice(2)
const SLOWDOWN = 4
const RUNS = 3
const KEYS = 100
const KEY_INTERVAL_MS = 120
const REMOTE_EDITS = 40
const REMOTE_INTERVAL_MS = 150
/** The browser reports everything that blocks the page for longer than this. */
const LONG_TASK_MS = 50
const GOAL_P95_MS = 50

const WEB_PORT = 3100
const SYNC_PORT = 1235
const projectId = process.env.GCLOUD_PROJECT!
/** The lowest rate that browsers play, because nobody listens and three hours are large. */
const SAMPLE_RATE = 3_000

interface Samples {
  readyMs: number[]
  keys: number[]
  remoteEdits: number[]
  longTasks: number[]
}

const meeting: Transcriber = {
  name: 'synthetic',
  callsBack: false,
  start: async () => ({ result: syntheticMeeting(Number(hours) * 3_600_000) }),
  collect: () => Promise.reject(new Error('there are no jobs')),
  words: (result) => result as ReturnType<typeof syntheticMeeting>,
}

const app = initializeApp({ projectId })
const server = createSyncServer({
  store: new FirestoreStore(getFirestore(app)),
  identity: new FirebaseIdentity(getAuth(app)),
  template: { title: '', document: Y.encodeStateAsUpdate(new Y.Doc()) },
  recordings: { files: new CloudFiles(getStorage(app).bucket(`${projectId}.firebasestorage.app`)), transcriber: meeting },
})
await server.listen(SYNC_PORT)

const web = spawn('pnpm', ['exec', 'next', 'start', '--port', String(WEB_PORT)], {
  cwd: new URL('../apps/web', import.meta.url),
  env: { ...process.env, SYNC_URL: `ws://localhost:${SYNC_PORT}`, FIREBASE_PROJECT_ID: projectId },
  stdio: ['ignore', 'ignore', 'inherit'],
  detached: true,
})
// It starts processes of its own, and this ends them too.
process.on('exit', () => process.kill(-web.pid!))

const token = await guestToken()
const audio = toneRecording(Number(hours) * 3_600, SAMPLE_RATE)
const room = await createFromRecording(`http://localhost:${SYNC_PORT}`, token, audio)

const other = new Y.Doc()
const provider = new SyncProvider({ url: `ws://localhost:${SYNC_PORT}`, room, doc: other, getToken: async () => token })
const blocks = other.getXmlFragment(TRANSCRIPT_FIELD)
provider.awareness.setLocalStateField('user', { name: '田中', color: '#b0543a' })
provider.connect()
await until('the transcript is there', () => blocks.length > 0, 30_000)

/** The other person types one letter in the middle of a paragraph, and their caret follows. */
function typeElsewhere(paragraph: number): void {
  const text = (blocks.get(paragraph) as Y.XmlElement).get(0) as Y.XmlText
  const place = Math.floor(text.length / 2)
  text.insert(place, 'あ')
  const caret = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, place + 1))
  provider.awareness.setLocalStateField('cursor', { anchor: caret, head: caret })
}

/** Runs in the page before anything else. */
function watch(longTaskMs: number): void {
  const samples: Samples = { readyMs: [], keys: [], remoteEdits: [], longTasks: [] }
  Object.assign(window, { samples })
  /** A message that is sent in a frame arrives after the browser has drawn it. */
  const whenDrawn = (start: number, into: number[]) =>
    requestAnimationFrame(() => {
      const { port1, port2 } = new MessageChannel()
      port1.onmessage = () => into.push(performance.now() - start)
      port2.postMessage(null)
    })
  addEventListener('keydown', ({ timeStamp }) => whenDrawn(timeStamp, samples.keys), true)
  new PerformanceObserver((list) => {
    for (const { duration } of list.getEntries()) if (duration > longTaskMs) samples.longTasks.push(duration)
  }).observe({ type: 'longtask', buffered: true })
  window.WebSocket = class extends WebSocket {
    constructor(...args: ConstructorParameters<typeof WebSocket>) {
      super(...args)
      this.addEventListener('message', ({ data }) => {
        const isEdit = data instanceof ArrayBuffer && new Uint8Array(data)[0] === 0
        if (isEdit) whenDrawn(performance.now(), samples.remoteEdits)
      })
    }
  }
  requestAnimationFrame(function look() {
    if (document.querySelector('.transcript[contenteditable=true] .segment-text')) whenDrawn(0, samples.readyMs)
    else requestAnimationFrame(look)
  })
}

const takeSamples = (page: Page) =>
  page.evaluate(() => {
    const { samples } = window as unknown as { samples: Samples }
    const copy = structuredClone(samples)
    for (const list of Object.values(samples) as number[][]) list.length = 0
    return copy
  })

async function metrics(devtools: CDPSession): Promise<Record<string, number>> {
  const { metrics } = await devtools.send('Performance.getMetrics')
  return Object.fromEntries(metrics.map(({ name, value }) => [name, value]))
}

/** Calls this at a steady pace, or as soon as the last call is done if that took longer. */
async function repeat(times: number, intervalMs: number, action: (index: number) => unknown): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    const pause = sleep(intervalMs)
    await action(index)
    await pause
  }
}

async function until200(url: string): Promise<void> {
  while (!(await fetch(url).then(({ ok }) => ok, () => false))) await sleep(50)
}

await until200(`http://localhost:${WEB_PORT}`)
const browser = await chromium.launch()
const opening: { readyMs: number; heapMB: number; elements: number }[] = []
const typing: Samples[] = []
const remote: Samples[] = []
const work = { ScriptDuration: 0, RecalcStyleDuration: 0, LayoutDuration: 0, TaskDuration: 0 }

for (let run = 0; run < RUNS; run += 1) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await context.newPage()
  await page.addInitScript(watch, LONG_TASK_MS)
  const devtools = await context.newCDPSession(page)
  await devtools.send('Performance.enable')
  await devtools.send('Emulation.setCPUThrottlingRate', { rate: SLOWDOWN })

  await page.goto(`http://localhost:${WEB_PORT}/t/${room}`)
  const play = page.getByRole('region', { name: '録音の再生' }).getByRole('button', { name: '再生' })
  await play.waitFor({ timeout: 120_000 })
  await page.waitForFunction(() => (window as unknown as { samples: Samples }).samples.readyMs.length > 0)
  const { readyMs } = await takeSamples(page)
  await devtools.send('HeapProfiler.collectGarbage')
  opening.push({
    readyMs: readyMs[0]!,
    heapMB: (await metrics(devtools)).JSHeapUsedSize! / 1024 ** 2,
    elements: await page.evaluate(() => document.querySelectorAll('*').length),
  })

  // In the middle of the meeting, in another paragraph each time.
  const paragraph = Math.floor(blocks.length / 2) + run * 20
  const text = page.locator('.segment-text').nth(paragraph)
  await text.evaluate((element) => element.scrollIntoView({ block: 'center' }))
  await text.click()
  await play.click()
  await page.waitForFunction(() => document.querySelector('audio')!.currentTime > 0 && !document.querySelector('audio')!.paused)
  await sleep(1_000)

  await takeSamples(page)
  const before = await metrics(devtools)
  await Promise.all([
    repeat(KEYS, KEY_INTERVAL_MS, () => page.keyboard.press('a')),
    repeat(Math.floor((KEYS * KEY_INTERVAL_MS) / 300), 300, () => typeElsewhere(paragraph + 3)),
  ])
  const after = await metrics(devtools)
  await sleep(300)
  typing.push(await takeSamples(page))
  for (const name of Object.keys(work) as (keyof typeof work)[]) work[name] += after[name]! - before[name]!
  if (!(await text.textContent())!.includes('a'.repeat(KEYS))) throw new Error('some keys did not arrive')

  await page.getByRole('button', { name: '一時停止' }).click()
  await sleep(500)
  await takeSamples(page)
  await repeat(REMOTE_EDITS, REMOTE_INTERVAL_MS, () => typeElsewhere(paragraph + 3))
  await sleep(300)
  remote.push(await takeSamples(page))
  await context.close()
}

const spread = (samples: number[]) => {
  const sorted = samples.toSorted((a, b) => a - b)
  return { p50: round(percentile(sorted, 0.5)), p95: round(percentile(sorted, 0.95)), max: round(percentile(sorted, 1)) }
}
const median = (samples: number[]) => round(percentile(samples.toSorted((a, b) => a - b), 0.5))
const perKey = (seconds: number) => round((seconds * 1_000) / (RUNS * KEYS))

const result = {
  hours: Number(hours),
  paragraphs: blocks.length,
  characters: blocks.toArray().reduce((sum, block) => sum + ((block as Y.XmlElement).get(0) as Y.XmlText).length, 0),
  processorSlowdown: SLOWDOWN,
  runs: RUNS,
  keys: typing.flatMap(({ keys }) => keys).length,
  keyToScreenMs: spread(typing.flatMap(({ keys }) => keys)),
  workPerKeyMs: {
    script: perKey(work.ScriptDuration),
    style: perKey(work.RecalcStyleDuration),
    layout: perKey(work.LayoutDuration),
    everything: perKey(work.TaskDuration),
  },
  longTasksWhileTyping: typing.flatMap(({ longTasks }) => longTasks).length,
  remoteEdits: remote.flatMap(({ remoteEdits }) => remoteEdits).length,
  remoteEditToScreenMs: spread(remote.flatMap(({ remoteEdits }) => remoteEdits)),
  longTasksForRemoteEdits: remote.flatMap(({ longTasks }) => longTasks).length,
  opening: {
    untilTypingWorksMs: median(opening.map(({ readyMs }) => readyMs)),
    heapMB: median(opening.map(({ heapMB }) => heapMB)),
    elements: median(opening.map(({ elements }) => elements)),
  },
}
console.log(result)
saveResult(resultName, result)
if (result.keyToScreenMs.p95 > GOAL_P95_MS) console.log(`typing p95 is over the goal of ${GOAL_P95_MS} ms`)
await browser.close()
provider.destroy()
process.exit()
