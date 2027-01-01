/**
 * Builds a test recording from the Japanese part of Mozilla Common Voice.
 *
 *   node bench/accuracy/build.ts <folder of the dataset> <minutes>
 *
 * The result goes to .accuracy/, which is not committed: the terms of the dataset do not
 * allow sharing its clips anywhere else. Only the list of clips is committed, so that
 * everyone who downloads the dataset themselves gets the same recording.
 *
 * These are sentences that people read aloud one by one, not a meeting.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { seededRandom } from '@minutely/transcript/synthetic'
import type { Turn } from './score.ts'

interface Clip {
  speaker: string
  file: string
  text: string
}

const SPEAKERS = ['A', 'B', 'C', 'D']
const RATE = 16_000
const BYTES_PER_MS = (RATE * 2) / 1000
/** Plain samples, as ffmpeg calls them. */
const FORMAT = ['-f', 's16le', '-ar', String(RATE), '-ac', '1']
/** More than any clip needs on average, so that nobody runs out of clips. */
const CLIPS_PER_MINUTE = 20
const PARALLEL = 6

const [dataset, minutesText] = process.argv.slice(2)
const minutes = Number(minutesText)
if (!dataset || !(minutes > 0)) throw new Error('usage: node bench/accuracy/build.ts <folder of the dataset> <minutes>')

const outDir = new URL('../../.accuracy/', import.meta.url).pathname
const listFile = new URL(`clips-${minutes}min.json`, import.meta.url).pathname
mkdirSync(outDir, { recursive: true })

const rows = readRows(path.join(dataset, 'validated.tsv'))
const clips = existsSync(listFile) ? readList() : chooseClips()

const turns: Turn[] = []
const sound: Buffer[] = []
const random = seededRandom(minutes)
let clock = 0
const used: [speaker: string, file: string][] = []
for (let start = 0; start < clips.length && clock < minutes * 60_000; start += PARALLEL) {
  const batch = clips.slice(start, start + PARALLEL)
  const decoded = await Promise.all(batch.map(({ file }) => decode(path.join(dataset, 'clips', file))))
  for (const [index, { speaker, file, text }] of batch.entries()) {
    if (clock >= minutes * 60_000) break
    const samples = decoded[index]!
    const durationMs = Math.round(samples.length / BYTES_PER_MS)
    turns.push({ speaker, text, startMs: clock, endMs: clock + durationMs })
    used.push([speaker, file])
    const pauseMs = 200 + Math.round(random() * 600)
    sound.push(samples, Buffer.alloc(pauseMs * BYTES_PER_MS))
    clock = Math.round(sound.reduce((sum, { length }) => sum + length, 0) / BYTES_PER_MS)
  }
}
if (clock < minutes * 60_000) throw new Error('the clips are too short, so there is not enough speech')

await encode(Buffer.concat(sound), path.join(outDir, `${minutes}min.mp3`))
writeFileSync(path.join(outDir, `${minutes}min.json`), JSON.stringify(turns))
if (!existsSync(listFile)) writeFileSync(listFile, `${JSON.stringify(used, null, 0).replaceAll('],[', '],\n[')}\n`)
console.log(`${turns.length} clips, ${(clock / 60_000).toFixed(1)} minutes, in ${outDir}`)

function readRows(file: string): Map<string, { client: string; text: string }> {
  const [header = '', ...lines] = readFileSync(file, 'utf8').trimEnd().split('\n')
  const names = header.split('\t')
  const column = (name: string) => {
    const index = names.indexOf(name)
    if (index < 0) throw new Error(`${file} has no column ${name}`)
    return index
  }
  const [client, clip, sentence] = [column('client_id'), column('path'), column('sentence')]
  return new Map(
    lines.map((line) => {
      const cells = line.split('\t')
      return [cells[clip]!, { client: cells[client]!, text: cells[sentence]! }]
    }),
  )
}

function readList(): Clip[] {
  const list = JSON.parse(readFileSync(listFile, 'utf8')) as [string, string][]
  return list.map(([speaker, file]) => {
    const row = rows.get(file)
    if (!row) throw new Error(`${file} is not in this version of the dataset`)
    return { speaker, file, text: row.text }
  })
}

/** Takes four people who have read enough sentences, and lets them take turns. */
function chooseClips(): Clip[] {
  const byPerson = Map.groupBy(rows, ([, { client }]) => client)
  const needed = Math.ceil((minutes * CLIPS_PER_MINUTE) / SPEAKERS.length)
  const people = [...byPerson.values()].filter((own) => own.length >= needed)
  if (people.length < SPEAKERS.length) throw new Error(`only ${people.length} people have read ${needed} sentences`)
  const shuffle = <T>(items: T[], random: () => number) =>
    items.map((item) => ({ item, order: random() })).sort((a, b) => a.order - b.order).map(({ item }) => item)

  const random = seededRandom(1)
  const own = shuffle(people, random).slice(0, SPEAKERS.length).map((clips) => shuffle(clips, random).slice(0, needed))
  const chosen: Clip[] = []
  let speaker = 0
  while (own.every((clips) => clips.length > 0)) {
    // One to four sentences, then someone else.
    speaker = (speaker + 1 + Math.floor(random() * (SPEAKERS.length - 1))) % SPEAKERS.length
    for (const [file, { text }] of own[speaker]!.splice(0, 1 + Math.floor(random() * 4))) {
      chosen.push({ speaker: SPEAKERS[speaker]!, file, text })
    }
  }
  return chosen
}

function decode(file: string): Promise<Buffer> {
  return ffmpeg(['-i', file, ...FORMAT, '-'])
}

async function encode(samples: Buffer, file: string): Promise<void> {
  await ffmpeg([...FORMAT, '-i', '-', '-b:a', '64k', '-y', file], samples)
}

function ffmpeg(args: string[], input?: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-loglevel', 'error', ...args], { stdio: ['pipe', 'pipe', 'inherit'] })
    const output: Buffer[] = []
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk))
    child.once('error', reject)
    child.once('close', (code) => (code === 0 ? resolve(Buffer.concat(output)) : reject(new Error(`ffmpeg ended with ${code}`))))
    child.stdin.end(input)
  })
}
