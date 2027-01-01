import diff from 'fast-diff'

/** A word of the recording, and when it was said. */
export type TimedWord = [text: string, startMs: number, endMs: number]

/**
 * The words of a recording as they were transcribed. They never change, and are kept
 * outside the shared document: marking each word in it would make it several times larger.
 */
export interface Timings {
  segments: { id: string; words: TimedWord[] }[]
}

/** A paragraph or heading of the transcript as it is now. */
export interface TextBlock {
  /** Both halves of a split paragraph keep the id. A paragraph that someone added has none. */
  segmentId: string | null
  text: string
}

export interface TextRange {
  /** Index of the block. */
  block: number
  from: number
  to: number
}

/** After this much silence, no word is the current one. */
const SILENCE_MS = 1_000

interface Word {
  startMs: number
  endMs: number
  /** Index of its segment, and its place in the text of that segment. */
  segment: number
  from: number
  to: number
}

/** Neighbouring blocks that came from the same segment. New ones belong to the group above them. */
interface Group {
  segment: number
  firstBlock: number
  endBlock: number
}

interface Alignment {
  /** The text now, and the segments it was compared with. */
  text: string
  segments: number[]
  /** For each letter now, where it was in the original text, or -1 if someone typed it. */
  original: Int32Array
  /** The other way round, or -1 if someone deleted it. */
  current: Int32Array
}

interface Passage extends Alignment {
  firstBlock: number
}

/**
 * Finds the time of a word, and the word at a time, after people have edited the text.
 *
 * Paragraphs remember which segment of the recording they came from, so only a few of
 * them have to be compared with their original words. A passage includes the paragraphs
 * next to it, because half of a paragraph can be split off and joined to its neighbour.
 */
export class WordTimes {
  readonly #words: Word[] = []
  readonly #texts: string[] = []
  readonly #firstWords: number[] = []
  readonly #segments = new Map<string, number>()
  #outline: { blocks: readonly TextBlock[]; groups: Group[]; groupOf: Map<number, number> } | null = null
  #latest: Alignment | null = null

  constructor({ segments }: Timings) {
    for (const [segment, { id, words }] of segments.entries()) {
      this.#firstWords.push(this.#words.length)
      this.#segments.set(id, segment)
      let from = 0
      for (const [text, startMs, endMs] of words) {
        this.#words.push({ startMs, endMs, segment, from, to: from + text.length })
        from += text.length
      }
      this.#texts.push(words.map(([text]) => text).join(''))
    }
  }

  /** The word that is being said at this time, as a number for {@link find}. */
  wordAt(ms: number): number | null {
    const index = lastIndex(this.#words.length, (word) => this.#words[word]!.startMs <= ms)
    return index >= 0 && ms < this.#words[index]!.endMs + SILENCE_MS ? index : null
  }

  /**
   * When the letter at this place was said. A letter that someone typed has the time of the
   * closest original word before it. Returns null above everything that was recorded.
   *
   * The blocks must be a new array after every change, as they are remembered.
   */
  timeAt(blocks: readonly TextBlock[], block: number, letter: number): number | null {
    const { groups } = this.#outlineOf(blocks)
    const index = lastIndex(groups.length, (group) => groups[group]!.firstBlock <= block)
    const group = groups[index]
    if (!group) return null
    const { firstBlock, original, segments } = this.#passageOf(blocks, index)

    const start = lettersIn(blocks, firstBlock, group.firstBlock)
    const end = start + lettersIn(blocks, group.firstBlock, group.endBlock)
    let place = Math.min(start + lettersIn(blocks, group.firstBlock, block) + letter, end - 1)
    while (place >= start && original[place]! < 0) place -= 1
    if (place < start) {
      place = start
      while (place < end && original[place]! < 0) place += 1
    }
    // A paragraph that was written again from the start still begins at the same time.
    if (place >= end) return this.#words[this.#firstWords[group.segment]!]?.startMs ?? null

    let offset = original[place]!
    let position = 0
    while (offset >= this.#texts[segments[position]!]!.length) offset -= this.#texts[segments[position++]!]!.length
    const segment = segments[position]!
    const first = this.#firstWords[segment]!
    const count = (this.#firstWords[segment + 1] ?? this.#words.length) - first
    return this.#words[first + lastIndex(count, (word) => this.#words[first + word]!.from <= offset)]!.startMs
  }

  /** Where a word is now. Null if it was deleted or replaced. */
  find(blocks: readonly TextBlock[], word: number): TextRange | null {
    const { segment, from, to } = this.#words[word]!
    const { groupOf } = this.#outlineOf(blocks)
    // A joined paragraph keeps only its first id, so the words can be further up.
    let home = segment
    while (home >= 0 && !groupOf.has(home)) home -= 1
    if (home < 0) return null
    const { firstBlock, current, segments } = this.#passageOf(blocks, groupOf.get(home)!)
    const position = segments.indexOf(segment)
    if (position < 0) return null

    const start = segments.slice(0, position).reduce((sum, index) => sum + this.#texts[index]!.length, 0)
    const letters = current.subarray(start + from, start + to).filter((place) => place >= 0)
    if (letters.length === 0) return null
    let place = letters[0]!
    let block = firstBlock
    while (place >= blocks[block]!.text.length) place -= blocks[block++]!.text.length
    const length = letters.at(-1)! + 1 - letters[0]!
    return { block, from: place, to: Math.min(place + length, blocks[block]!.text.length) }
  }

  #outlineOf(blocks: readonly TextBlock[]) {
    if (this.#outline?.blocks === blocks) return this.#outline
    const groups: Group[] = []
    const groupOf = new Map<number, number>()
    for (const [index, { segmentId }] of blocks.entries()) {
      const segment = segmentId === null ? undefined : this.#segments.get(segmentId)
      const last = groups.at(-1)
      if (segment !== undefined && segment !== last?.segment) {
        if (!groupOf.has(segment)) groupOf.set(segment, groups.length)
        groups.push({ segment, firstBlock: index, endBlock: index + 1 })
      } else if (last) {
        last.endBlock = index + 1
      }
    }
    return (this.#outline = { blocks, groups, groupOf })
  }

  #passageOf(blocks: readonly TextBlock[], index: number): Passage {
    const { groups } = this.#outlineOf(blocks)
    // Someone can also move a paragraph. Then the one next to it says nothing about it.
    const isInOrder = (group: number) => group > 0 && group < groups.length && groups[group - 1]!.segment < groups[group]!.segment
    const first = isInOrder(index) ? index - 1 : index
    const last = isInOrder(index + 1) ? index + 1 : index
    const { firstBlock } = groups[first]!
    const text = blocks
      .slice(firstBlock, groups[last]!.endBlock)
      .map((block) => block.text)
      .join('')

    const segments: number[] = []
    const isPresent = finder(text)
    const present = new Set(groups.slice(first, last + 1).map(({ segment }) => segment))
    const end = last + 1 === groups.length ? this.#texts.length : isInOrder(last + 1) ? groups[last + 1]!.segment : groups[last]!.segment + 1
    for (let segment = groups[first]!.segment; segment < end; segment += 1) {
      // The id of this one is gone. Either it was joined to another paragraph, or deleted.
      if (present.has(segment) || isPresent(this.#texts[segment]!)) segments.push(segment)
    }

    const latest = this.#latest
    if (latest?.text === text && latest.segments.join() === segments.join()) return { ...latest, firstBlock }
    const before = segments.map((segment) => this.#texts[segment]!).join('')
    this.#latest = { text, segments, ...compare(before, text) }
    return { ...this.#latest, firstBlock }
  }
}

/** How many letters in a row a deleted paragraph is unlikely to share with another one. */
const RUN_LENGTH = 8

/** Returns a function that tells if some part of another text appears in this one. */
function finder(text: string): (other: string) => boolean {
  let runs: Set<string> | null = null
  return (other) => {
    if (other.length <= RUN_LENGTH) return text.includes(other)
    runs ??= new Set(Array.from({ length: text.length }, (_, index) => text.slice(index, index + RUN_LENGTH)))
    for (let index = 0; index + RUN_LENGTH <= other.length; index += 1) {
      if (runs.has(other.slice(index, index + RUN_LENGTH))) return true
    }
    return false
  }
}

function lettersIn(blocks: readonly TextBlock[], from: number, to: number): number {
  let count = 0
  for (let index = from; index < to; index += 1) count += blocks[index]!.text.length
  return count
}

function compare(before: string, now: string): Pick<Alignment, 'original' | 'current'> {
  const original = new Int32Array(now.length).fill(-1)
  const current = new Int32Array(before.length).fill(-1)
  let old = 0
  let place = 0
  for (const [change, text] of diff(before, now)) {
    if (change === diff.EQUAL) {
      for (let index = 0; index < text.length; index += 1) {
        original[place + index] = old + index
        current[old + index] = place + index
      }
    }
    if (change !== diff.INSERT) old += text.length
    if (change !== diff.DELETE) place += text.length
  }
  return { original, current }
}

/** The last of some numbers for which something is true, if it is true for all before it. Otherwise -1. */
function lastIndex(count: number, isTrue: (index: number) => boolean): number {
  let low = 0
  let high = count
  while (low < high) {
    const middle = (low + high) >> 1
    if (isTrue(middle)) low = middle + 1
    else high = middle
  }
  return low - 1
}
