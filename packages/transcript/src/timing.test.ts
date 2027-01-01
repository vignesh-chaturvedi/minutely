import { describe, expect, test } from 'vitest'
import { importRecording } from './recording.ts'
import { syntheticMeeting } from './synthetic.ts'
import { WordTimes, type TextBlock, type Timings } from './timing.ts'

/** Words of one second each. */
function timingsOf(...segments: string[][]): Timings {
  let clock = 0
  return {
    segments: segments.map((words, index) => ({
      id: `s${index + 1}`,
      words: words.map((text) => [text, clock, (clock += 1_000)]),
    })),
  }
}

const block = (segmentId: string | null, text: string): TextBlock => ({ segmentId, text })

/** The time of the first place where a text appears. */
function timeOf(times: WordTimes, blocks: TextBlock[], text: string): number | null {
  const index = blocks.findIndex((candidate) => candidate.text.includes(text))
  return times.timeAt(blocks, index, blocks[index]!.text.indexOf(text))
}

/** The text that is marked while a word is spoken. */
function marked(times: WordTimes, blocks: TextBlock[], word: number): string | null {
  const range = times.find(blocks, word)
  return range && blocks[range.block]!.text.slice(range.from, range.to)
}

const recording = timingsOf(['来週', 'の', '会議', 'です。'], ['資料', 'を', '共有', 'します。'], ['はい。'])
const original = [block('s1', '来週の会議です。'), block('s2', '資料を共有します。'), block('s3', 'はい。')]

test('every letter of a word has the time of the word', () => {
  const times = new WordTimes(recording)
  expect([0, 1, 2, 3, 4, 5, 8].map((letter) => times.timeAt(original, 0, letter))).toEqual([
    0, 0, 1_000, 2_000, 2_000, 3_000, 3_000,
  ])
  expect(times.timeAt(original, 2, 0)).toBe(8_000)
})

test('the current word is the one being said, until a second after it', () => {
  const times = new WordTimes({ segments: [{ id: 's1', words: [['はい', 500, 900], ['では', 3_000, 3_400]] }] })
  expect([0, 499, 500, 899, 1_899, 1_900, 2_999, 3_000, 4_400].map((ms) => times.wordAt(ms))).toEqual([
    null, null, 0, 0, 0, null, null, 1, null,
  ])
})

describe('after edits', () => {
  test('a corrected word keeps its time, and so do the words around it', () => {
    const times = new WordTimes(recording)
    const blocks = [block('s1', '再来週の打ち合わせです。'), ...original.slice(1)]
    expect(timeOf(times, blocks, '来週')).toBe(0)
    expect(timeOf(times, blocks, 'です')).toBe(3_000)
    // What was typed has the time of the word before it.
    expect(timeOf(times, blocks, '打ち')).toBe(1_000)
    expect(marked(times, blocks, 2)).toBeNull()
    expect(marked(times, blocks, 3)).toBe('です。')
  })

  test('both halves of a split paragraph keep their times', () => {
    const times = new WordTimes(recording)
    const blocks = [original[0]!, block('s2', '資料を'), block('s2', '共有します。'), original[2]!]
    expect(timeOf(times, blocks, '共有')).toBe(6_000)
    expect(times.find(blocks, 6)).toEqual({ block: 2, from: 0, to: 2 })
    expect(times.find(blocks, 8)).toEqual({ block: 3, from: 0, to: 3 })
  })

  test('joined paragraphs keep their times', () => {
    const times = new WordTimes(recording)
    const blocks = [block('s1', '来週の会議です。資料を共有します。はい。')]
    expect(timeOf(times, blocks, '共有')).toBe(6_000)
    expect(timeOf(times, blocks, 'はい')).toBe(8_000)
    expect(marked(times, blocks, 6)).toBe('共有')
  })

  test('a word that is split in two is marked up to the break', () => {
    const times = new WordTimes(recording)
    const blocks = [original[0]!, block('s2', '資料を共'), block('s2', '有します。')]
    expect(times.find(blocks, 6)).toEqual({ block: 1, from: 3, to: 4 })
    expect(times.timeAt(blocks, 2, 0)).toBe(6_000)
  })

  test('a deleted paragraph has no current word, and the others stay right', () => {
    const times = new WordTimes(recording)
    const blocks = [original[0]!, original[2]!]
    expect(marked(times, blocks, 4)).toBeNull()
    expect(marked(times, blocks, 8)).toBe('はい。')
  })

  test('new paragraphs and headings have the time of the words above them', () => {
    const times = new WordTimes(recording)
    const blocks = [block(null, '議題'), original[0]!, block(null, '補足'), ...original.slice(1)]
    expect(times.timeAt(blocks, 0, 0)).toBeNull()
    expect(times.timeAt(blocks, 2, 0)).toBe(3_000)
    expect(timeOf(times, blocks, '資料')).toBe(4_000)
    expect(marked(times, blocks, 4)).toBe('資料')
  })

  test('a paragraph that was moved up keeps its times', () => {
    const times = new WordTimes(recording)
    const blocks = [original[2]!, original[0]!, original[1]!]
    expect(timeOf(times, blocks, 'はい')).toBe(8_000)
    expect(timeOf(times, blocks, '会議')).toBe(2_000)
  })

  test('a paragraph that was written again has the time where it began', () => {
    const times = new WordTimes(recording)
    expect(times.timeAt([...original.slice(0, 2), block('s3', 'ABC')], 2, 1)).toBe(8_000)
    expect(times.timeAt([...original.slice(0, 2), block('s3', '')], 2, 0)).toBe(8_000)
  })

  test('half a paragraph that was joined to its neighbour keeps its times', () => {
    const times = new WordTimes(recording)
    const blocks = [block('s1', '来週の会議です。資料を'), block('s2', '共有します。'), original[2]!]
    expect(timeOf(times, blocks, '資料')).toBe(4_000)
    expect(timeOf(times, blocks, '共有')).toBe(6_000)
    expect(times.find(blocks, 4)).toEqual({ block: 0, from: 8, to: 10 })
  })

  test('deleting most of a long recording does not make the rest slow or wrong', () => {
    const { transcript, timings } = importRecording('', syntheticMeeting(3 * 60 * 60_000))
    const segments = transcript.blocks.flatMap((each) => (each.type === 'segment' ? [each] : []))
    const blocks = [...segments.slice(0, 2), ...segments.slice(-2)]
    const times = new WordTimes(timings)
    const start = performance.now()
    expect(blocks.map((_, index) => times.timeAt(blocks, index, 0))).toEqual(blocks.map(({ startMs }) => startMs))
    expect(performance.now() - start).toBeLessThan(1_000)
  })
})

test('an empty recording has no words', () => {
  const times = new WordTimes({ segments: [] })
  expect(times.wordAt(0)).toBeNull()
  expect(times.timeAt([block('s1', 'はい')], 0, 0)).toBeNull()
})
