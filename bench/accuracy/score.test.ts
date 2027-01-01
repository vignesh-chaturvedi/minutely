import type { SpokenWord } from '@minutely/transcript/recording'
import { expect, test } from 'vitest'
import { characterErrorRate, editDistance, normalize, speakerErrorRates, type Turn } from './score.ts'

const turn = (speaker: string, startMs: number, endMs: number, text = ''): Turn => ({ speaker, startMs, endMs, text })
const word = (speaker: string | null, startMs: number, endMs: number, text = ''): SpokenWord => ({ speaker, startMs, endMs, text })

test('only what was said counts', () => {
  expect(normalize('「ＡＢテスト」は、 10時から。')).toBe('abテストは10時から')
  expect(normalize('データー・センター')).toBe('データーセンター')
})

test('counts the letters that differ', () => {
  expect(editDistance('会議を始めます', '会議を始めます')).toBe(0)
  expect(editDistance('会議を始めます', '会議お始めますね')).toBe(2)
  expect(editDistance('', 'あい')).toBe(2)
  expect(editDistance('𠮷野', '吉野')).toBe(1)
  expect(characterErrorRate([turn('a', 0, 1, '会議を、'), turn('b', 1, 2, '始めます。')], [word('x', 0, 2, '会議お始めます')])).toBe(1 / 7)
})

test('the names that the service gives to the speakers do not matter', () => {
  const turns = [turn('a', 0, 100), turn('b', 100, 200), turn('a', 200, 300)]
  expect(speakerErrorRates(turns, [word('2', 0, 100), word('1', 100, 200), word('2', 200, 300)], 1_000)).toEqual([0])
})

test('speech with the wrong speaker, or without one, is an error', () => {
  const turns = [turn('a', 0, 400), turn('b', 400, 800)]
  const words = [word('1', 0, 300), word('2', 300, 400), word('2', 400, 700), word(null, 700, 800)]
  expect(speakerErrorRates(turns, words, 1_000)).toEqual([0.25])
})

test('two people who were heard as one are only half right', () => {
  const turns = [turn('a', 0, 100), turn('b', 100, 200)]
  expect(speakerErrorRates(turns, [word('1', 0, 100), word('1', 100, 200)], 1_000)).toEqual([0.5])
})

test('each part of a recording has its own rate, and pauses do not count', () => {
  const turns = [turn('a', 0, 900), turn('b', 1_100, 1_900), turn('a', 2_000, 2_900)]
  const words = [word('1', 0, 900), word('1', 950, 1_050), word('2', 1_100, 1_900), word('2', 2_000, 2_900)]
  expect(speakerErrorRates(turns, words, 1_000)).toEqual([0, 0, 1])
})
