import type { Node as ProseMirrorNode, ResolvedPos } from '@tiptap/pm/model'
import { TextSelection, type Command, type EditorState } from '@tiptap/pm/state'

/** The speaker of the closest segment above a top-level position. */
function speakerBefore(doc: ProseMirrorNode, index: number): string | null {
  for (let i = index; i >= 0; i -= 1) {
    const node = doc.child(i)
    if (node.type.name === 'segment') return node.attrs.speakerId as string | null
  }
  return null
}

function blockTypes(state: EditorState) {
  const { segment, section } = state.schema.nodes
  if (!segment || !section) throw new Error('The transcript schema is not loaded')
  return { segment, section }
}

/**
 * Enter starts a new paragraph for the same speaker. A second Enter, in the
 * still empty paragraph, turns it into a section heading.
 */
export const splitTranscriptBlock: Command = (state, dispatch) => {
  const { segment, section } = blockTypes(state)
  const tr = state.tr.deleteSelection()
  const { $from } = tr.selection
  const node = $from.parent
  if ($from.depth !== 1) return false

  const index = $from.index(0)
  const speakerId = speakerBefore(tr.doc, index)

  if (node.type === segment && node.content.size === 0) {
    tr.setNodeMarkup($from.before(), section, {})
  } else if ($from.parentOffset === 0) {
    // At the start of a block: make room above, and leave the block itself alone.
    tr.insert($from.before(), segment.create({ speakerId }))
  } else {
    // The time the second half starts at is unknown, so it has none.
    const segmentId = node.type === segment ? (node.attrs.segmentId as string | null) : null
    tr.split($from.pos, 1, [{ type: segment, attrs: { segmentId, speakerId } }])
  }
  dispatch?.(tr.scrollIntoView())
  return true
}

/**
 * Joins the blocks on either side of a top-level position. Headings and
 * paragraphs never merge into each other: an empty one is removed, and
 * otherwise only the caret moves.
 */
function joinAt(state: EditorState, position: number, dispatch: Parameters<Command>[1]): boolean {
  const $position: ResolvedPos = state.doc.resolve(position)
  const before = $position.nodeBefore
  const after = $position.nodeAfter
  if (!before || !after) return false

  const tr = state.tr
  if (before.type === after.type) {
    const { endMs } = after.attrs
    tr.join(position)
    if (before.type.name === 'segment' && endMs !== null) {
      tr.setNodeAttribute(position - before.nodeSize, 'endMs', endMs)
    }
  } else if (before.content.size === 0) {
    tr.delete(position - before.nodeSize, position)
  } else {
    if (after.content.size === 0) tr.delete(position, position + after.nodeSize)
    tr.setSelection(TextSelection.create(tr.doc, position - 1))
  }
  dispatch?.(tr.scrollIntoView())
  return true
}

/** Backspace at the start of a block. */
export const joinTranscriptBlockBackward: Command = (state, dispatch) => {
  const { empty, $from } = state.selection
  if (!empty || $from.depth !== 1 || $from.parentOffset > 0) return false

  const { segment, section } = blockTypes(state)
  if ($from.parent.type === section) {
    const speakerId = speakerBefore(state.doc, $from.index(0))
    dispatch?.(state.tr.setNodeMarkup($from.before(), segment, { speakerId }))
    return true
  }
  return joinAt(state, $from.before(), dispatch)
}

/** Delete at the end of a block. */
export const joinTranscriptBlockForward: Command = (state, dispatch) => {
  const { empty, $from } = state.selection
  if (!empty || $from.depth !== 1 || $from.parentOffset < $from.parent.content.size) return false
  return joinAt(state, $from.after(), dispatch)
}
