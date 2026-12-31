import { getSchema } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { EditorState, TextSelection, type Command } from '@tiptap/pm/state'
import { describe, expect, test } from 'vitest'
import {
  joinTranscriptBlockBackward,
  joinTranscriptBlockForward,
  splitTranscriptBlock,
} from './commands.ts'
import { Segment, transcriptExtensions } from './schema.ts'

const schema = getSchema([...transcriptExtensions, Segment])

/**
 * Builds a document from lines such as "A: hello" or "# Heading". A | marks the
 * caret. Segment n covers seconds n to n + 1.
 */
function stateFrom(...lines: string[]): EditorState {
  let caret = 1
  let position = 0
  const blocks = lines.map((line, index) => {
    const isSection = line.startsWith('# ')
    const raw = isSection ? line.slice(2) : line.slice(3)
    const text = raw.replace('|', '')
    if (raw.includes('|')) caret = position + 1 + raw.indexOf('|')
    position += text.length + 2
    const content = text ? [schema.text(text)] : []
    if (isSection) return schema.node('section', null, content)
    const attrs = {
      segmentId: `s${index}`,
      speakerId: line[0],
      startMs: index * 1000,
      endMs: (index + 1) * 1000,
    }
    return schema.node('segment', attrs, content)
  })
  const doc = schema.node('doc', null, blocks)
  return EditorState.create({ doc, selection: TextSelection.create(doc, caret) })
}

function describeState({ doc, selection }: EditorState): string[] {
  return doc.content.content.map((node: ProseMirrorNode, index) => {
    let text = node.textContent
    if (selection.$from.index(0) === index) {
      const offset = selection.$from.parentOffset
      text = `${text.slice(0, offset)}|${text.slice(offset)}`
    }
    return node.type.name === 'section' ? `# ${text}` : `${node.attrs.speakerId}: ${text}`
  })
}

function run(command: Command, state: EditorState): EditorState {
  let next = state
  const handled = command(state, (tr) => {
    next = state.apply(tr)
  })
  expect(handled).toBe(true)
  next.doc.check()
  return next
}

describe('Enter', () => {
  test('splits a paragraph and keeps the speaker', () => {
    const state = run(splitTranscriptBlock, stateFrom('A: こんに|ちは'))
    expect(describeState(state)).toEqual(['A: こんに', 'A: |ちは'])
    expect(state.doc.child(0).attrs).toMatchObject({ segmentId: 's0', startMs: 0 })
    expect(state.doc.child(1).attrs).toMatchObject({ segmentId: 's0', startMs: null, endMs: null })
  })

  test('twice at the end of a paragraph starts a section', () => {
    const once = run(splitTranscriptBlock, stateFrom('A: 以上です|'))
    expect(describeState(once)).toEqual(['A: 以上です', 'A: |'])
    expect(describeState(run(splitTranscriptBlock, once))).toEqual(['A: 以上です', '# |'])
  })

  test('at the start of a paragraph adds one above and keeps its time', () => {
    const state = run(splitTranscriptBlock, stateFrom('A: はい', 'B: |次は'))
    expect(describeState(state)).toEqual(['A: はい', 'B: ', 'B: |次は'])
    expect(state.doc.child(2).attrs).toMatchObject({ segmentId: 's1', startMs: 1000 })
  })

  test('after a heading starts a paragraph with the speaker above it', () => {
    const state = run(splitTranscriptBlock, stateFrom('B: はい', '# 議題|', 'A: では'))
    expect(describeState(state)).toEqual(['B: はい', '# 議題', 'B: |', 'A: では'])
  })

  test('replaces the selected text', () => {
    const state = stateFrom('A: あいうえお')
    const selected = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 2, 5)))
    expect(describeState(run(splitTranscriptBlock, selected))).toEqual(['A: あ', 'A: |お'])
  })
})

describe('Backspace at the start', () => {
  test('joins two paragraphs and extends the time', () => {
    const state = run(joinTranscriptBlockBackward, stateFrom('A: はい', 'B: |そうです'))
    expect(describeState(state)).toEqual(['A: はい|そうです'])
    expect(state.doc.child(0).attrs).toMatchObject({ segmentId: 's0', startMs: 0, endMs: 2000 })
  })

  test('turns a heading back into a paragraph', () => {
    const state = run(joinTranscriptBlockBackward, stateFrom('A: はい', '# |議題'))
    expect(describeState(state)).toEqual(['A: はい', 'A: |議題'])
  })

  test('never merges a paragraph into a heading', () => {
    const state = run(joinTranscriptBlockBackward, stateFrom('# 議題', 'A: |はい'))
    expect(describeState(state)).toEqual(['# 議題|', 'A: はい'])
  })

  test('removes an empty paragraph below a heading', () => {
    const state = run(joinTranscriptBlockBackward, stateFrom('# 議題', 'A: |'))
    expect(describeState(state)).toEqual(['# 議題|'])
  })

  test('leaves other positions to the editor', () => {
    expect(joinTranscriptBlockBackward(stateFrom('A: は|い'))).toBe(false)
    expect(joinTranscriptBlockBackward(stateFrom('A: |はい'))).toBe(false)
  })
})

describe('Delete at the end', () => {
  test('joins the next paragraph', () => {
    const state = run(joinTranscriptBlockForward, stateFrom('A: はい|', 'B: そうです'))
    expect(describeState(state)).toEqual(['A: はい|そうです'])
  })

  test('removes an empty heading above a paragraph', () => {
    const state = run(joinTranscriptBlockForward, stateFrom('# |', 'A: はい'))
    expect(describeState(state)).toEqual(['A: |はい'])
  })
})
