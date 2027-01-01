import { expect, test } from 'vitest'
import { editRandomly } from './random-edits.ts'
import { importRecording } from './recording.ts'
import { syntheticMeeting } from './synthetic.ts'
import { WordTimes } from './timing.ts'

const MINUTE = 60_000

test('a click finds the right word after 500 random edits', () => {
  const { transcript, timings } = importRecording('', syntheticMeeting(30 * MINUTE))
  const { blocks, untouched, counts } = editRandomly(transcript, timings, 500, 1)
  expect(Math.min(...Object.values(counts))).toBeGreaterThan(20)

  const times = new WordTimes(timings)
  const right = untouched.filter(({ startMs, block, from }) => Math.abs(times.timeAt(blocks, block, from)! - startMs) <= 150)
  const found = untouched.filter(({ index, block, from, to }) => {
    const range = times.find(blocks, index)
    return range?.block === block && range.from === from && range.to === to
  })
  expect(right.length / untouched.length).toBeGreaterThanOrEqual(0.95)
  expect(found.length / untouched.length).toBeGreaterThanOrEqual(0.95)
})
