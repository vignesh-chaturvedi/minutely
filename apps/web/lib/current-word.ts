import { blockStart, textBlocks } from '@minutely/transcript/blocks'
import type { TextBlock, WordTimes } from '@minutely/transcript/timing'
import type { Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'

/** The name that the style sheet uses. */
const HIGHLIGHT = 'current-word'

/**
 * Connects the recording to the text: where the current word is, and when a place was said.
 *
 * The word is marked with a CSS highlight. That only paints, and changes neither the page
 * nor the document. So it cannot disturb someone who is typing, or a Japanese conversion.
 */
export class CurrentWord {
  readonly #editor: Editor
  readonly #times: WordTimes
  #doc: ProseMirrorNode | null = null
  #blocks: TextBlock[] = []
  #word: number | null = null
  #range: Range | null = null
  #text = ''

  constructor(editor: Editor, times: WordTimes) {
    this.#editor = editor
    this.#times = times
  }

  /** Marks the word at this time. Scrolls to it only if the reader was following along. */
  show(ms: number, { follow }: { follow: boolean }): void {
    const word = this.#times.wordAt(ms)
    if (word === this.#word && this.#doc === this.#editor.state.doc) return
    const wasVisible = this.#range !== null && isVisible(this.#range)
    this.#word = word
    const range = word === null ? null : this.#rangeOf(word)
    if (!range) {
      // Between two words the last one keeps its place, so that scrolling can go on from there.
      CSS.highlights?.delete(HIGHLIGHT)
      return
    }
    this.#mark(range)
    if (follow && wasVisible && !isVisible(range)) scrollToRange(range)
  }

  /** Marks the same word again if the editor has redrawn its text, for an edit or for someone's caret. */
  refresh(): void {
    if (this.#word === null || (this.#range && String(this.#range) === this.#text)) return
    const range = this.#rangeOf(this.#word)
    if (range) this.#mark(range)
    else this.clear()
  }

  clear(): void {
    CSS.highlights?.delete(HIGHLIGHT)
  }

  /** When the letter under the pointer was said. Null if there is none, or nobody said it. */
  timeAtPoint(x: number, y: number): number | null {
    const { view, state } = this.#editor
    const position = view.posAtCoords({ left: x, top: y })?.pos
    if (position === undefined) return null
    const $position = state.doc.resolve(position)
    if ($position.depth !== 1) return null
    // The position is the gap closest to the pointer, which can be on either side of the letter.
    const offset = $position.parentOffset
    const isBefore = offset > 0 && contains(this.#rangeBetween(position - 1, position), x, y)
    return this.#times.timeAt(this.#currentBlocks(), $position.index(0), isBefore ? offset - 1 : offset)
  }

  #mark(range: Range): void {
    this.#range = range
    this.#text = String(range)
    CSS.highlights?.set(HIGHLIGHT, new Highlight(range))
  }

  #currentBlocks(): TextBlock[] {
    const { doc } = this.#editor.state
    if (this.#doc !== doc) {
      this.#doc = doc
      this.#blocks = textBlocks(doc)
    }
    return this.#blocks
  }

  #rangeOf(word: number): Range | null {
    const place = this.#times.find(this.#currentBlocks(), word)
    if (!place) return null
    const start = blockStart(this.#editor.state.doc, place.block)
    return this.#rangeBetween(start + place.from, start + place.to)
  }

  #rangeBetween(from: number, to: number): Range {
    const { view } = this.#editor
    const start = view.domAtPos(from, 1)
    const end = view.domAtPos(to, -1)
    const range = new Range()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
    return range
  }
}

function contains(range: Range, x: number, y: number): boolean {
  return [...range.getClientRects()].some(
    ({ left, right, top, bottom }) => x >= left && x <= right && y >= top && y <= bottom,
  )
}

/** The bars at the top and the bottom cover a part of the window. */
const TOP_MARGIN = 64
const BOTTOM_MARGIN = 96

function isVisible(range: Range): boolean {
  const { top, bottom, height } = range.getBoundingClientRect()
  return height > 0 && bottom > TOP_MARGIN && top < window.innerHeight - BOTTOM_MARGIN
}

function scrollToRange(range: Range): void {
  const isCalm = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const top = range.getBoundingClientRect().top - window.innerHeight / 3
  window.scrollBy({ top, behavior: isCalm ? 'instant' : 'smooth' })
}
