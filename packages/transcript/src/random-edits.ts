import { getSchema } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { EditorState, TextSelection, type Command, type Transaction } from '@tiptap/pm/state'
import { blockStart, textBlocks } from './blocks.ts'
import { joinTranscriptBlockBackward, splitTranscriptBlock } from './commands.ts'
import type { Transcript } from './document.ts'
import { Segment, transcriptExtensions } from './schema.ts'
import { seededRandom } from './synthetic.ts'
import type { TextBlock, Timings } from './timing.ts'

const schema = getSchema([...transcriptExtensions, Segment])

const REPLACEMENTS = ['会議', '資料', 'えっと', 'します', 'の', 'ABテスト', '打ち合わせ', 'です。', 'こちら', 'は']

/** Where a word of the recording is after the edits. */
export interface UntouchedWord {
  /** Its place among all words of the recording. */
  index: number
  startMs: number
  block: number
  from: number
  to: number
}

export interface EditedTranscript {
  blocks: TextBlock[]
  /** The words that no edit changed or cut in two. */
  untouched: UntouchedWord[]
  counts: Record<EditKind, number>
}

export type EditKind = 'replace' | 'insert' | 'delete' | 'split' | 'join'

/** How often people do each thing. Correcting words is most of the work on a transcript. */
const KINDS: EditKind[] = ['replace', 'replace', 'replace', 'insert', 'insert', 'delete', 'delete', 'split', 'join', 'join']

/**
 * Edits a transcript in random places with the same commands as the editor, and follows
 * where each word goes. This is how a test knows the right answer without using {@link WordTimes}.
 */
export function editRandomly(transcript: Transcript, timings: Timings, edits: number, seed: number): EditedTranscript {
  const random = seededRandom(seed)
  const below = (limit: number) => Math.floor(random() * limit)
  let state = EditorState.create({ doc: toDocument(transcript) })

  let position = 0
  const words: { text: string; startMs: number; from: number; to: number }[] = []
  for (const { words: timed } of timings.segments) {
    position += 1
    for (const [text, startMs] of timed) {
      words.push({ text, startMs, from: position, to: position + text.length })
      position += text.length
    }
    position += 1
  }

  const apply = (transaction: Transaction) => {
    for (const word of words) {
      word.from = transaction.mapping.map(word.from, 1)
      word.to = transaction.mapping.map(word.to, -1)
    }
    state = state.apply(transaction)
  }
  const press = (command: Command, caret: number) => {
    apply(state.tr.setSelection(TextSelection.create(state.doc, caret)))
    return command(state, apply)
  }

  const counts: EditedTranscript['counts'] = { replace: 0, insert: 0, delete: 0, split: 0, join: 0 }
  let done = 0
  while (done < edits) {
    const kind = KINDS[below(KINDS.length)]!
    const index = below(state.doc.childCount)
    const length = state.doc.child(index).content.size
    const start = blockStart(state.doc, index)
    if (kind === 'join') {
      if (!press(joinTranscriptBlockBackward, start)) continue
    } else {
      if (length < 4) continue
      const from = start + 1 + below(length - 2)
      const to = Math.min(from + 1 + below(6), start + length)
      const text = REPLACEMENTS[below(REPLACEMENTS.length)]!
      if (kind === 'split') press(splitTranscriptBlock, from)
      else if (kind === 'insert') apply(state.tr.insertText(text, from))
      else if (kind === 'delete') apply(state.tr.delete(from, to))
      else apply(state.tr.insertText(text, from, to))
    }
    counts[kind] += 1
    done += 1
  }

  const untouched = words.flatMap(({ text, startMs, from, to }, index): UntouchedWord[] => {
    if (to - from !== text.length || state.doc.textBetween(from, to) !== text) return []
    const $from = state.doc.resolve(from)
    return [{ index, startMs, block: $from.index(0), from: $from.parentOffset, to: $from.parentOffset + text.length }]
  })
  return { blocks: textBlocks(state.doc), untouched, counts }
}

function toDocument({ blocks }: Transcript): ProseMirrorNode {
  const nodes = blocks.map((block) => {
    if (block.type === 'section') return schema.node('section', null, schema.text(block.title))
    const { segmentId, speakerId, startMs, endMs, text } = block
    return schema.node('segment', { segmentId, speakerId, startMs, endMs }, schema.text(text))
  })
  return schema.node('doc', null, nodes)
}
