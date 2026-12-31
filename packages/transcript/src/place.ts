import type { Node as ProseMirrorNode } from '@tiptap/pm/model'

/** A stretch of text that differs between two versions of a transcript. */
export interface Change {
  from: number
  /** Where it ends in the old version, and in the new one. */
  oldTo: number
  newTo: number
}

/** The text of some blocks, one per line. */
function textOf(doc: ProseMirrorNode, from: number, to: number): string {
  const lines: string[] = []
  for (let index = from; index < to; index += 1) lines.push(doc.child(index).textContent)
  return lines.join('\n')
}

/** Finds a place in {@link textOf} in the document. Each line has two borders, but only one line break. */
const positionAt = (start: number, text: string, offset: number): number =>
  start + 1 + offset + (text.slice(0, offset).match(/\n/g)?.length ?? 0)

/**
 * Compares only the text. A paragraph that was split off has no start time, for
 * example, but to someone writing in it, it is still the same paragraph.
 */
export function findChange(before: ProseMirrorNode, after: ProseMirrorNode): Change | null {
  // Blocks that nobody touched are the same objects, which makes long transcripts fast.
  const shorter = Math.min(before.childCount, after.childCount)
  let first = 0
  while (first < shorter && before.child(first) === after.child(first)) first += 1
  let same = 0
  while (
    same < shorter - first &&
    before.child(before.childCount - same - 1) === after.child(after.childCount - same - 1)
  ) {
    same += 1
  }
  // One untouched block stays in, so that there is always a line to point into.
  if (first > 0) first -= 1
  else if (same > 0) same -= 1

  let start = 0
  for (let index = 0; index < first; index += 1) start += before.child(index).nodeSize
  const oldText = textOf(before, first, before.childCount - same)
  const newText = textOf(after, first, after.childCount - same)
  if (oldText === newText) return null

  const limit = Math.min(oldText.length, newText.length)
  let head = 0
  while (head < limit && oldText[head] === newText[head]) head += 1
  let tail = 0
  while (tail < limit - head && oldText.at(-tail - 1) === newText.at(-tail - 1)) tail += 1
  return {
    from: positionAt(start, oldText, head),
    oldTo: positionAt(start, oldText, oldText.length - tail),
    newTo: positionAt(start, newText, newText.length - tail),
  }
}

/**
 * Follows a place in the text through a change by someone else. Returns null if they
 * replaced the text around it, because then it has no counterpart.
 */
export function followPlace(before: ProseMirrorNode, after: ProseMirrorNode, place: number): number | null {
  const change = findChange(before, after)
  if (!change || place < change.from) return place
  const shifted = place + change.newTo - change.oldTo
  if (place > change.oldTo) return shifted
  if (place === change.from) {
    // If they wrote exactly here, stay behind our own last letter, so that our word stays in
    // one piece. At the start of a paragraph there is none, so stay before the next letter.
    const isAtStart = before.resolve(place).parentOffset === 0
    return isAtStart && change.from === change.oldTo ? shifted : place
  }
  return place === change.oldTo ? shifted : null
}
