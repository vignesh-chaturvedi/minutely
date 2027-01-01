import type { SpokenWord } from '@minutely/transcript/recording'

/** What one person really says, without a break. */
export interface Turn {
  speaker: string
  text: string
  startMs: number
  endMs: number
}

/** Leaves only what was said: no punctuation and no spaces, and full-width letters like normal ones. */
export function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{Letter}\p{Number}\p{Mark}ー]/gu, '')
}

/** The smallest number of letters to add, remove or replace to get from one text to the other. */
export function editDistance(from: string, to: string): number {
  const [a, b] = [Array.from(from), Array.from(to)]
  let previous = Uint32Array.from({ length: b.length + 1 }, (_, index) => index)
  let current = new Uint32Array(b.length + 1)
  for (let row = 1; row <= a.length; row += 1) {
    current[0] = row
    for (let column = 1; column <= b.length; column += 1) {
      const replaced = previous[column - 1]! + (a[row - 1] === b[column - 1] ? 0 : 1)
      current[column] = Math.min(replaced, previous[column]! + 1, current[column - 1]! + 1)
    }
    ;[previous, current] = [current, previous]
  }
  return previous[b.length]!
}

/** The share of letters that are wrong, missing or too many. */
export function characterErrorRate(turns: readonly Turn[], words: readonly SpokenWord[]): number {
  const expected = normalize(turns.map(({ text }) => text).join(''))
  return editDistance(expected, normalize(words.map(({ text }) => text).join(''))) / expected.length
}

/**
 * The share of the recognised speech that has the wrong speaker, in each part of a recording.
 *
 * The service does not know the names, so each real speaker is paired with at most one of
 * its speakers, in the way that gives the best result for the whole recording.
 */
export function speakerErrorRates(turns: readonly Turn[], words: readonly SpokenWord[], partMs: number): number[] {
  const matches: { real: string; heard: string | null; ms: number; part: number }[] = []
  let turn = 0
  for (const { startMs, endMs, speaker } of words) {
    const middle = (startMs + endMs) / 2
    while (turn < turns.length && turns[turn]!.endMs <= middle) turn += 1
    const real = turns[turn]
    // In the pause between two turns, nobody can be right.
    if (!real || middle < real.startMs) continue
    matches.push({ real: real.speaker, heard: speaker, ms: endMs - startMs, part: Math.floor(middle / partMs) })
  }

  const shared = new Map<string, Map<string, number>>()
  for (const { real, heard, ms } of matches) {
    if (heard === null) continue
    const row = shared.get(real) ?? new Map<string, number>()
    shared.set(real, row.set(heard, (row.get(heard) ?? 0) + ms))
  }
  const names = bestPairs([...shared])

  const parts = Array.from({ length: Math.max(0, ...matches.map(({ part }) => part + 1)) }, () => ({ all: 0, wrong: 0 }))
  for (const { real, heard, ms, part } of matches) {
    parts[part]!.all += ms
    if (heard === null || names.get(real) !== heard) parts[part]!.wrong += ms
  }
  return parts.map(({ all, wrong }) => (all === 0 ? 0 : wrong / all))
}

/** Tries every way to pair the speakers. There are only a few, so this is quick. */
function bestPairs(rows: [real: string, heard: Map<string, number>][]): Map<string, string> {
  const search = (index: number, taken: ReadonlySet<string>): { ms: number; pairs: [string, string][] } => {
    const row = rows[index]
    if (!row) return { ms: 0, pairs: [] }
    let best = search(index + 1, taken)
    for (const [heard, ms] of row[1]) {
      if (taken.has(heard)) continue
      const rest = search(index + 1, new Set([...taken, heard]))
      if (rest.ms + ms > best.ms) best = { ms: rest.ms + ms, pairs: [[row[0], heard], ...rest.pairs] }
    }
    return best
  }
  return new Map(search(0, new Set()).pairs)
}
