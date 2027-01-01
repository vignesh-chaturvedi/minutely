/**
 * Types into a long transcript in a real browser, with the processor slowed down to a quarter.
 * The recording plays meanwhile, and someone else types three paragraphs below.
 *
 *   pnpm bench:typing                       this version, 3 hours
 *
 * It can also take another length, and compare versions that were built in folders of their own.
 * They take turns, so that other work on the computer disturbs all of them equally:
 *
 *   pnpm with-emulators "node bench/typing.ts 3 typing before=../minutely-before after=."
 *
 * A key counts as done when the browser has drawn the frame that shows it. At 60 frames a second
 * that takes up to 17 ms even if there is nothing to do.
 *
 * The page also times a fixed calculation around each part. A round in which that was slow says more
 * about the computer than about the app, so it is saved separately and another round takes its place.
 */
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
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

const [hours = '3', resultName = 'typing', ...folders] = process.argv.slice(2)
const versions = (folders.length > 0 ? folders : ['now=.']).map((argument, index) => {
  const [name = '', folder = '.'] = argument.split('=')
  return { name, folder: resolve(folder, 'apps/web'), address: `http://localhost:${3100 + index}` }
})
const SLOWDOWN = 4
const ROUNDS = 5
const MAX_ROUNDS = 12
/** A round is steady if the fixed calculation never took longer than this, compared with its best time. */
const STEADY = 1.3
const KEYS = 60
const KEY_INTERVAL_MS = 120
const REMOTE_EDITS = 25
const REMOTE_INTERVAL_MS = 150
/** The browser reports everything that blocks the page for longer than this. */
const LONG_TASK_MS = 50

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

for (const { folder, address } of versions) {
  const web = spawn('pnpm', ['exec', 'next', 'start', '--port', new URL(address).port], {
    cwd: folder,
    env: { ...process.env, SYNC_URL: `ws://localhost:${SYNC_PORT}`, FIREBASE_PROJECT_ID: projectId },
    stdio: ['ignore', 'ignore', 'inherit'],
    detached: true,
  })
  // It starts processes of its own, and this ends them too.
  process.on('exit', () => process.kill(-web.pid!))
}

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

/**
 * How long a fixed calculation takes in the page, which depends only on the computer. It is a function of
 * the browser, because a loop written here would run several times faster once the browser has optimised it.
 */
const checkSpeed = (page: Page) =>
  page.evaluate(() => {
    const text = 'a'.repeat(200_000)
    const times = Array.from({ length: 5 }, () => {
      const start = performance.now()
      for (let call = 0; call < 12; call += 1) encodeURIComponent(text + call)
      return performance.now() - start
    })
    return times.toSorted((a, b) => a - b)[2]!
  })

interface Run {
  /** Before typing, after it, and after the other person's edits. */
  speedChecksMs: number[]
  readyMs: number
  heapMB: number
  elements: number
  typing: Samples
  remote: Samples
  /** Seconds that the page was busy while typing. */
  work: Record<string, number>
}

const browser = await chromium.launch()

/** Opens the transcript, types into one paragraph, and then only watches the other person type. */
async function measure(address: string, paragraph: number): Promise<Run> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await context.newPage()
  await page.addInitScript(watch, LONG_TASK_MS)
  const devtools = await context.newCDPSession(page)
  await devtools.send('Performance.enable')
  await devtools.send('Emulation.setCPUThrottlingRate', { rate: SLOWDOWN })

  await page.goto(`${address}/t/${room}`)
  const play = page.getByRole('region', { name: '録音の再生' }).getByRole('button', { name: '再生' })
  await play.waitFor({ timeout: 120_000 })
  await page.waitForFunction(() => (window as unknown as { samples: Samples }).samples.readyMs.length > 0)
  const { readyMs } = await takeSamples(page)
  await devtools.send('HeapProfiler.collectGarbage')
  const heapMB = (await metrics(devtools)).JSHeapUsedSize! / 1024 ** 2
  const elements = await page.evaluate(() => document.querySelectorAll('*').length)

  const text = page.locator('.segment-text').nth(paragraph)
  await text.evaluate((element) => element.scrollIntoView({ block: 'center' }))
  await text.click()
  await play.click()
  await page.waitForFunction(() => document.querySelector('audio')!.currentTime > 0 && !document.querySelector('audio')!.paused)
  await sleep(1_000)

  const speedChecksMs = [await checkSpeed(page)]
  await takeSamples(page)
  const before = await metrics(devtools)
  await Promise.all([
    repeat(KEYS, KEY_INTERVAL_MS, () => page.keyboard.press('a')),
    repeat(Math.floor((KEYS * KEY_INTERVAL_MS) / 300), 300, () => typeElsewhere(paragraph + 3)),
  ])
  const after = await metrics(devtools)
  await sleep(300)
  const typing = await takeSamples(page)
  if (!(await text.textContent())!.includes('a'.repeat(KEYS))) throw new Error('some keys did not arrive')

  await page.getByRole('button', { name: '一時停止' }).click()
  await sleep(500)
  speedChecksMs.push(await checkSpeed(page))
  await takeSamples(page)
  await repeat(REMOTE_EDITS, REMOTE_INTERVAL_MS, () => typeElsewhere(paragraph + 3))
  await sleep(300)
  const remote = await takeSamples(page)
  speedChecksMs.push(await checkSpeed(page))
  await context.close()
  const work = Object.fromEntries(Object.keys(after).map((name) => [name, after[name]! - before[name]!]))
  return { speedChecksMs, readyMs: readyMs[0]!, heapMB, elements, typing, remote, work }
}

const share = (samples: number[], part: number) => percentile(samples.toSorted((a, b) => a - b), part)
const median = (samples: number[]) => round(share(samples, 0.5))

/** The percentiles of the median round, so that one disturbed round does not decide the result. */
const spread = (rounds: number[][]) => ({
  p50: median(rounds.map((samples) => share(samples, 0.5))),
  p95: median(rounds.map((samples) => share(samples, 0.95))),
  p95OfEachRound: rounds.map((samples) => round(share(samples, 0.95))),
})

function summarize(runs: Run[]) {
  const keys = runs.map(({ typing }) => typing.keys)
  const edits = runs.map(({ remote }) => remote.remoteEdits)
  const workPerKey = (name: string) => median(runs.map(({ work, typing }) => (work[name]! * 1_000) / typing.keys.length))
  return {
    keys: keys.flat().length,
    keyToScreenMs: spread(keys),
    workPerKeyMs: {
      script: workPerKey('ScriptDuration'),
      layout: workPerKey('LayoutDuration'),
      everything: workPerKey('TaskDuration'),
    },
    remoteEdits: edits.flat().length,
    remoteEditToScreenMs: spread(edits),
    longTasksForRemoteEdits: runs.flatMap(({ remote }) => remote.longTasks).length,
    opening: {
      untilTypingWorksMs: median(runs.map(({ readyMs }) => readyMs)),
      heapMB: median(runs.map(({ heapMB }) => heapMB)),
      elements: median(runs.map(({ elements }) => elements)),
    },
  }
}

for (const { address } of versions) {
  while (!(await fetch(address).then(({ ok }) => ok, () => false))) await sleep(50)
}
/** Measures every version once. Each goes first in turn, and types where nobody has typed yet. */
async function measureRound(index: number): Promise<Run[]> {
  const runs: Run[] = []
  for (let turn = 0; turn < versions.length; turn += 1) {
    const version = (index + turn) % versions.length
    const paragraph = Math.floor(blocks.length / 2) + (index * versions.length + turn) * 10
    runs[version] = await measure(versions[version]!.address, paragraph)
  }
  return runs
}

const slowestCheck = (runs: Run[]) => Math.max(...runs.flatMap(({ speedChecksMs }) => speedChecksMs))
const rounds: Run[][] = []
let steady: Run[][] = []
while (steady.length < ROUNDS) {
  if (rounds.length === MAX_ROUNDS) throw new Error('the computer is too busy to measure anything')
  rounds.push(await measureRound(rounds.length))
  const best = Math.min(...rounds.flat().flatMap(({ speedChecksMs }) => speedChecksMs))
  steady = rounds.filter((runs) => slowestCheck(runs) <= best * STEADY)
  console.log(`round ${rounds.length}: slowest check ${round(slowestCheck(rounds.at(-1)!))} ms, best ${round(best)} ms`)
}
const disturbed = rounds.filter((runs) => !steady.includes(runs))

const result = {
  hours: Number(hours),
  paragraphs: blocks.length,
  characters: blocks.toArray().reduce((sum, block) => sum + ((block as Y.XmlElement).get(0) as Y.XmlText).length, 0),
  processorSlowdown: SLOWDOWN,
  versions: Object.fromEntries(versions.map(({ name }, index) => [name, summarize(steady.map((runs) => runs[index]!))])),
  slowestSpeedCheckMs: steady.map((runs) => round(slowestCheck(runs))),
  roundsLeftOut: disturbed.map((runs) => ({
    slowestSpeedCheckMs: round(slowestCheck(runs)),
    keyToScreenP95Ms: Object.fromEntries(versions.map(({ name }, index) => [name, round(share(runs[index]!.typing.keys, 0.95))])),
  })),
}
console.dir(result, { depth: null })
saveResult(resultName, result)
await browser.close()
provider.destroy()
process.exit()
