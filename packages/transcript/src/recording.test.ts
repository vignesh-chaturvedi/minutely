import { expect, test } from 'vitest'
import { importRecording, type SpokenWord } from './recording.ts'

/** Words of 500 ms each, one after the other. */
function say(...words: [speaker: string | null, text: string, pauseMs?: number][]): SpokenWord[] {
  let clock = 0
  return words.map(([speaker, text, pauseMs = 0]) => {
    const startMs = clock + pauseMs
    clock = startMs + 500
    return { text, startMs, endMs: clock, speaker }
  })
}

const texts = (words: SpokenWord[]) =>
  importRecording('', words).transcript.blocks.map((block) => (block.type === 'segment' ? block.text : ''))

test('each change of speaker starts a paragraph, and speakers are numbered as they appear', () => {
  const { transcript, timings } = importRecording(
    '定例会議',
    say(['b', 'では'], ['b', '始めます。'], ['a', 'はい。'], ['b', '次に']),
  )
  expect(transcript).toEqual({
    title: '定例会議',
    speakers: { speaker1: { name: '話者1' }, speaker2: { name: '話者2' } },
    blocks: [
      { type: 'segment', segmentId: 's1', speakerId: 'speaker1', startMs: 0, endMs: 1000, text: 'では始めます。' },
      { type: 'segment', segmentId: 's2', speakerId: 'speaker2', startMs: 1000, endMs: 1500, text: 'はい。' },
      { type: 'segment', segmentId: 's3', speakerId: 'speaker1', startMs: 1500, endMs: 2000, text: '次に' },
    ],
  })
  expect(timings.segments[0]).toEqual({ id: 's1', words: [['では', 0, 500], ['始めます。', 500, 1000]] })
})

test('a word without a speaker belongs to the person who was speaking', () => {
  expect(texts(say([null, 'えっと'], ['a', 'はい'], [null, 'そう'], ['b', 'では']))).toEqual(['えっとはいそう', 'では'])
})

test('a recording without any speakers has one', () => {
  const { transcript } = importRecording('', say([null, 'はい'], [null, 'では']))
  expect(transcript.speakers).toEqual({ speaker1: { name: '話者1' } })
  expect(transcript.blocks).toHaveLength(1)
})

test('a long pause starts a paragraph', () => {
  expect(texts(say(['a', 'はい'], ['a', 'では', 1_999], ['a', '次に', 2_000]))).toEqual(['はいでは', '次に'])
})

test('a long speech is divided after a sentence, or at the limit if it has none', () => {
  const sentence = (length: number) => `${'あ'.repeat(length - 1)}。`
  expect(texts(say(['a', sentence(100)], ['a', sentence(20)], ['a', sentence(10)]))).toEqual([
    sentence(100) + sentence(20),
    sentence(10),
  ])
  const endless = texts(say(...Array.from({ length: 70 }, (): [string, string] => ['a', 'あいうえお'])))
  expect(endless.map((text) => text.length)).toEqual([300, 50])
})

test('spaces stay between words but not around a paragraph', () => {
  const { transcript, timings } = importRecording('', say(['a', 'Hello '], ['a', 'there. '], ['b', ' Hi '], ['b', ' ']))
  expect(transcript.blocks).toMatchObject([{ text: 'Hello there.' }, { text: 'Hi' }])
  // The times have to spell the same text.
  expect(timings.segments.map(({ words }) => words.map(([text]) => text))).toEqual([['Hello ', 'there.'], ['Hi']])
})
