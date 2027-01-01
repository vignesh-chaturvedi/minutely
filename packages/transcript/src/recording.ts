import type { SegmentBlock, Transcript } from './document.ts'
import type { TimedWord, Timings } from './timing.ts'

/** One spoken word, as a transcription service reports it. Punctuation and spaces belong to the word before. */
export interface SpokenWord {
  text: string
  startMs: number
  endMs: number
  /** The service's own name for the speaker. Null if it could not tell. */
  speaker: string | null
}

/** A pause this long starts a new paragraph. */
const PAUSE_MS = 2_000
/** A paragraph this long ends with its sentence. Without a full stop it ends at the limit. */
const LONG_PARAGRAPH = 120
const PARAGRAPH_LIMIT = 300

const SENTENCE_END = /[。．.？！?!]\s*$/

/** Turns spoken words into a transcript, and keeps the time of each word next to it. */
export function importRecording(
  title: string,
  words: readonly SpokenWord[],
): { transcript: Transcript; timings: Timings } {
  const speakers = new Map<string | null, string>()
  const paragraphs: { speakerId: string; words: TimedWord[]; length: number }[] = []
  let speaker = words.find((word) => word.speaker !== null)?.speaker ?? null

  for (const word of words) {
    // Some services leave single words without a speaker.
    speaker = word.speaker ?? speaker
    if (!speakers.has(speaker)) speakers.set(speaker, `speaker${speakers.size + 1}`)
    const speakerId = speakers.get(speaker)!

    const paragraph = paragraphs.at(-1)
    const last = paragraph?.words.at(-1)
    const isNew =
      !paragraph ||
      !last ||
      paragraph.speakerId !== speakerId ||
      word.startMs - last[2] >= PAUSE_MS ||
      paragraph.length >= PARAGRAPH_LIMIT ||
      (paragraph.length >= LONG_PARAGRAPH && SENTENCE_END.test(last[0]))
    if (word.text.trim() === '') continue
    const text = isNew ? word.text.trimStart() : word.text
    const timed: TimedWord = [text, word.startMs, word.endMs]
    if (isNew) paragraphs.push({ speakerId, words: [timed], length: text.length })
    else {
      paragraph.words.push(timed)
      paragraph.length += text.length
    }
  }

  const segments = paragraphs.map(({ words }, index) => {
    const [text, startMs, endMs] = words.at(-1)!
    return { id: `s${index + 1}`, words: words.with(-1, [text.trimEnd(), startMs, endMs]) }
  })
  const blocks = segments.map(
    ({ id, words }, index): SegmentBlock => ({
      type: 'segment',
      segmentId: id,
      speakerId: paragraphs[index]!.speakerId,
      startMs: words[0]![1],
      endMs: words.at(-1)![2],
      text: words.map(([text]) => text).join(''),
    }),
  )
  const names = [...speakers.values()].map((id, index) => [id, { name: `話者${index + 1}` }])
  return { transcript: { title, speakers: Object.fromEntries(names), blocks }, timings: { segments } }
}
