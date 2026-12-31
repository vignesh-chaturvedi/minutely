import { getSchema } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { EditorState } from '@tiptap/pm/state'
import { describe, expect, test } from 'vitest'
import { findChange, followPlace } from './place.ts'
import { Segment, transcriptExtensions } from './schema.ts'

const schema = getSchema([...transcriptExtensions, Segment])

const docFrom = (lines: string[]): ProseMirrorNode =>
  schema.node(
    'doc',
    null,
    lines.map((line) => schema.node('segment', null, line ? [schema.text(line)] : [])),
  )

/** Where the | is, and the document without it. */
function read(...lines: string[]): { doc: ProseMirrorNode; place: number } {
  const line = lines.findIndex((text) => text.includes('|'))
  const above = lines.slice(0, line).reduce((size, text) => size + text.length + 2, 0)
  return {
    doc: docFrom(lines.map((text) => text.replace('|', ''))),
    place: above + 1 + lines[line]!.indexOf('|'),
  }
}

describe('a place stays where it was in the text when someone', () => {
  const cases: [what: string, before: string[], after: string[]][] = [
    ['types before it', ['会議|の資料'], ['新しい会議|の資料']],
    ['types after it', ['会議|の資料'], ['会議|の新しい資料']],
    ['types exactly there', ['会議|'], ['会議|の資料']],
    ['types at the start of our paragraph', ['|会議'], ['次の|会議']],
    ['types in our empty paragraph', ['a', '|', 'c'], ['a', '会議|', 'c']],
    ['deletes before it', ['新しい会議|の資料'], ['会議|の資料']],
    ['deletes right before it', ['会議の|資料'], ['会議|資料']],
    ['deletes right after it', ['会議|の資料'], ['会議|資料']],
    ['splits our paragraph before it', ['はい。会議|'], ['はい。', '会議|']],
    ['splits our paragraph after it', ['会議|です。はい'], ['会議|です。', 'はい']],
    ['splits our paragraph exactly there', ['はい。|会議'], ['はい。|', '会議']],
    ['joins our paragraph to the one above', ['はい。', '会議|'], ['はい。会議|']],
    ['joins the next paragraph to ours', ['会議|', 'はい。'], ['会議|はい。']],
    ['adds a paragraph above', ['a', '|会議'], ['a', 'b', '|会議']],
    ['adds a paragraph above our empty one', ['a', '|', 'c'], ['a', 'b', '|', 'c']],
    ['adds a paragraph below', ['会議|', 'c'], ['会議|', 'b', 'c']],
    ['adds the first paragraph', ['会議|'], ['b', '会議|']],
    ['removes a paragraph above', ['a', 'b', '会議|'], ['a', '会議|']],
    ['types far away', ['a', '会議|', 'c', 'd'], ['a', '会議|', 'c', 'dd']],
  ]
  test.each(cases)('%s', (_, before, after) => {
    const from = read(...before)
    const to = read(...after)
    expect(followPlace(from.doc, to.doc, from.place)).toBe(to.place)
  })

  test('replaces the text around it: it is lost', () => {
    const { doc, place } = read('a', 'bc|de', 'f')
    expect(followPlace(doc, docFrom(['a', 'X', 'f']), place)).toBeNull()
  })
})

test('finds the text that was added', () => {
  const before = docFrom(['会議', 'はい'])
  const after = docFrom(['会議の資料', 'はい'])
  const change = findChange(before, after)!
  expect(after.textBetween(change.from, change.newTo)).toBe('の資料')
  expect(findChange(before, docFrom(['会議', 'はい']))).toBeNull()
})

test('agrees with ProseMirror about 2,000 random edits', () => {
  let state = 7
  const random = (limit: number) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0
    return Math.floor((state / 2 ** 32) * limit)
  }
  let next = 0x4e00
  // No letter appears twice. Otherwise two answers can both be right.
  const word = (length: number) => String.fromCodePoint(...Array.from({ length }, () => next++))

  for (let round = 0; round < 2_000; round += 1) {
    next = 0x4e00
    const doc = docFrom(Array.from({ length: 4 }, () => word(1 + random(5))))
    const { tr } = EditorState.create({ doc })
    const position = () => {
      const block = random(doc.childCount)
      let start = 1
      for (let i = 0; i < block; i += 1) start += doc.child(i).nodeSize
      return start + random(doc.child(block).content.size + 1)
    }
    const a = position()
    const b = position()
    if (random(2)) tr.insertText(word(3), a)
    else if (random(2)) tr.split(a)
    else tr.delete(Math.min(a, b), Math.max(a, b))

    const [from, to] = [Math.min(a, b), Math.max(a, b)]
    doc.descendants((node, start) => {
      if (!node.isTextblock) return
      for (let place = start + 1; place <= start + 1 + node.content.size; place += 1) {
        // On the edge of an edit there is a choice, which the cases above are about.
        if (place >= from && place <= to) continue
        expect(followPlace(doc, tr.doc, place)).toBe(tr.mapping.map(place))
      }
    })
  }
})
