import { expect, test } from 'vitest'
import * as Y from 'yjs'
import {
  addSpeaker,
  encodeTranscript,
  formatTime,
  MAX_SPEAKER_NAME_LENGTH,
  renameSpeaker,
  shareEmptyBlocks,
  SPEAKERS_FIELD,
  TRANSCRIPT_FIELD,
} from './document.ts'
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

test('a speaker gets a new name, but never an empty or endless one', () => {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, encodeTranscript(sampleTranscript))
  const speakers = doc.getMap<{ name: string }>(SPEAKERS_FIELD)
  const [id = ''] = speakers.keys()

  renameSpeaker(doc, id, '  高橋 ')
  expect(speakers.get(id)).toEqual({ name: '高橋' })
  renameSpeaker(doc, id, '   ')
  expect(speakers.get(id)).toEqual({ name: '高橋' })
  renameSpeaker(doc, id, 'あ'.repeat(100))
  expect(speakers.get(id)?.name).toHaveLength(MAX_SPEAKER_NAME_LENGTH)
})

test('giving a speaker the name they have sends nothing to the others', () => {
  const doc = new Y.Doc()
  const id = addSpeaker(doc, '高橋')
  let updates = 0
  doc.on('update', () => (updates += 1))
  renameSpeaker(doc, id, '高橋')
  expect(updates).toBe(0)
})

test('two people who each add a speaker at the same time end up with both', () => {
  const [sato, tanaka] = [new Y.Doc(), new Y.Doc()]
  const ids = [addSpeaker(sato, '高橋'), addSpeaker(tanaka, '伊藤')]
  Y.applyUpdate(sato, Y.encodeStateAsUpdate(tanaka))
  expect([...sato.getMap(SPEAKERS_FIELD).keys()].sort()).toEqual(ids.sort())
})
