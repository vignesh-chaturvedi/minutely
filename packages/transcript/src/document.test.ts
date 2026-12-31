import { expect, test } from 'vitest'
import * as Y from 'yjs'
import { encodeTranscript, formatTime, TRANSCRIPT_FIELD } from './document.ts'
import { sampleTranscript } from './sample.ts'

test('importing the same transcript twice does not duplicate it', () => {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, encodeTranscript(sampleTranscript))
  const once = doc.getXmlFragment(TRANSCRIPT_FIELD).toString()
  Y.applyUpdate(doc, encodeTranscript(sampleTranscript))

  expect(doc.getXmlFragment(TRANSCRIPT_FIELD).toString()).toBe(once)
  expect(doc.getXmlFragment(TRANSCRIPT_FIELD).length).toBe(sampleTranscript.blocks.length)
})

test.each([
  [0, '0:00'],
  [7_900, '0:07'],
  [750_000, '12:30'],
  [3_723_000, '1:02:03'],
])('formatTime(%i) is %s', (ms, expected) => {
  expect(formatTime(ms)).toBe(expected)
})
