import { expect, test } from 'vitest'
import * as Y from 'yjs'
import { encodeTranscript, formatTime, shareEmptyBlocks, TRANSCRIPT_FIELD } from './document.ts'
import { sampleTranscript } from './sample.ts'

test('importing the same transcript twice does not duplicate it', () => {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, encodeTranscript(sampleTranscript))
  const once = doc.getXmlFragment(TRANSCRIPT_FIELD).toString()
  Y.applyUpdate(doc, encodeTranscript(sampleTranscript))

  expect(doc.getXmlFragment(TRANSCRIPT_FIELD).toString()).toBe(once)
  expect(doc.getXmlFragment(TRANSCRIPT_FIELD).length).toBe(sampleTranscript.blocks.length)
})

test('two people who start the same empty paragraph write into the same text', () => {
  const [sato, tanaka] = [new Y.Doc(), new Y.Doc()]
  for (const doc of [sato, tanaka]) shareEmptyBlocks(doc)
  const blocks = (doc: Y.Doc) => doc.getXmlFragment(TRANSCRIPT_FIELD)
  const textOf = (doc: Y.Doc) => (blocks(doc).get(0) as Y.XmlElement).get(0) as Y.XmlText
  const exchange = () => {
    const [ours, theirs] = [Y.encodeStateAsUpdate(sato), Y.encodeStateAsUpdate(tanaka)]
    Y.applyUpdate(tanaka, ours)
    Y.applyUpdate(sato, theirs)
  }
  blocks(sato).insert(0, [new Y.XmlElement('segment')])
  exchange()
  textOf(sato).insert(0, 'abc')
  textOf(tanaka).insert(0, 'xyz')
  exchange()

  for (const doc of [sato, tanaka]) {
    expect((blocks(doc).get(0) as Y.XmlElement).length).toBe(1)
    expect(textOf(doc).toString()).toMatch(/^(abcxyz|xyzabc)$/)
  }
})

test('a paragraph that already has text keeps only that', () => {
  const doc = new Y.Doc()
  shareEmptyBlocks(doc)
  const block = new Y.XmlElement('segment')
  block.insert(0, [new Y.XmlText('会議')])
  doc.getXmlFragment(TRANSCRIPT_FIELD).insert(0, [block])
  expect(doc.getXmlFragment(TRANSCRIPT_FIELD).toString()).toBe('<segment>会議</segment>')
})

test.each([
  [0, '0:00'],
  [7_900, '0:07'],
  [750_000, '12:30'],
  [3_723_000, '1:02:03'],
])('formatTime(%i) is %s', (ms, expected) => {
  expect(formatTime(ms)).toBe(expected)
})
