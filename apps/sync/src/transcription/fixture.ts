import { setTimeout as sleep } from 'node:timers/promises'
import type { SpokenWord } from '@minutely/transcript/recording'
import { sampleTranscript } from '@minutely/transcript/sample'
import { TranscriptionError, type Audio, type Transcriber } from './transcriber.ts'

/**
 * Answers every recording with the same short meeting, for tests and for trying the app
 * without an account. The times fit a recording in which each paragraph of the sample
 * starts and ends when the sample says so.
 */
export class Fixture implements Transcriber {
  readonly name = 'fixture'
  readonly callsBack = false
  readonly #delayMs: number

  constructor({ delayMs = 1_000 } = {}) {
    this.#delayMs = delayMs
  }

  async start(audio: Audio, signal: AbortSignal): Promise<{ result: SpokenWord[] }> {
    if (!/^(audio|video)\//.test(audio.contentType)) throw new TranscriptionError('unsupported', audio.contentType)
    await sleep(this.#delayMs, null, { signal })
    return { result: sampleWords() }
  }

  collect(): Promise<never> {
    throw new Error('the fixture has no jobs')
  }

  words(result: unknown): SpokenWord[] {
    return result as SpokenWord[]
  }
}

/** The words of the sample. Each one takes as much of its paragraph as it has letters. */
export function sampleWords(): SpokenWord[] {
  const segmenter = new Intl.Segmenter('ja', { granularity: 'word' })
  const words: SpokenWord[] = []
  for (const block of sampleTranscript.blocks) {
    if (block.type === 'section') continue
    const { text, startMs, endMs, speakerId } = block
    const timeOf = (letter: number) => Math.round(startMs + ((endMs - startMs) * letter) / text.length)
    for (const { segment, index, isWordLike } of segmenter.segment(text)) {
      const last = words.at(-1)
      if (isWordLike || !last || index === 0) {
        words.push({ text: segment, startMs: timeOf(index), endMs: timeOf(index + segment.length), speaker: speakerId })
      } else {
        last.text += segment
        last.endMs = timeOf(index + segment.length)
      }
    }
  }
  return words
}
