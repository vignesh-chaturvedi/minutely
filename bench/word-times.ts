/**
 * How often a click finds the right word in a transcript that people have edited a lot.
 *
 * Each run makes 500 random edits, then clicks 200 random words that no edit touched.
 * The right answer comes from following each word through every edit.
 */
import { editRandomly, type EditedTranscript } from '@minutely/transcript/random-edits'
import { importRecording } from '@minutely/transcript/recording'
import { seededRandom, syntheticMeeting } from '@minutely/transcript/synthetic'
import { WordTimes } from '@minutely/transcript/timing'
import { percentile, round, saveResult } from './results.ts'

const EDITS = 500
const CLICKS = 200
const RUNS = 20
const LIMIT_MS = 150
const MINUTE = 60_000

function measure(minutes: number) {
  let withinLimit = 0
  let marked = 0
  const shares: number[] = []
  const delays: number[] = []
  const counts: EditedTranscript['counts'] = { replace: 0, insert: 0, delete: 0, split: 0, join: 0 }
  let words = 0
  for (let seed = 1; seed <= RUNS; seed += 1) {
    const meeting = syntheticMeeting(minutes * MINUTE, { seed })
    words = meeting.length
    const { transcript, timings } = importRecording('', meeting)
    const edited = editRandomly(transcript, timings, EDITS, seed)
    for (const [kind, count] of Object.entries(edited.counts)) counts[kind as keyof typeof counts] += count

    const times = new WordTimes(timings)
    const random = seededRandom(seed + 1_000)
    let right = 0
    for (let click = 0; click < CLICKS; click += 1) {
      const word = edited.untouched[Math.floor(random() * edited.untouched.length)]!
      const letter = word.from + Math.floor(random() * (word.to - word.from))
      const start = performance.now()
      const time = times.timeAt(edited.blocks, word.block, letter)
      delays.push(performance.now() - start)
      if (time !== null && Math.abs(time - word.startMs) <= LIMIT_MS) right += 1
      const range = times.find(edited.blocks, word.index)
      if (range?.block === word.block && range.from === word.from && range.to === word.to) marked += 1
    }
    withinLimit += right
    shares.push(right / CLICKS)
  }
  delays.sort((a, b) => a - b)
  const clicks = RUNS * CLICKS
  return {
    recordingMinutes: minutes,
    words,
    edits: counts,
    clicks,
    within150msPercent: round((withinLimit / clicks) * 100),
    worstRunPercent: round(Math.min(...shares) * 100),
    rightWordMarkedPercent: round((marked / clicks) * 100),
    lookupMs: { p50: round(percentile(delays, 0.5)), p95: round(percentile(delays, 0.95)), max: round(delays.at(-1)!) },
  }
}

// The shorter the recording, the more edits there are in each paragraph.
const results = [10, 60, 180].map(measure)
console.table(results, ['recordingMinutes', 'clicks', 'within150msPercent', 'worstRunPercent', 'rightWordMarkedPercent'])
saveResult('word-times', { editsPerRun: EDITS, runs: RUNS, results })
