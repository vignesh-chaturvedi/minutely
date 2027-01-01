import type { SpokenWord } from './recording.ts'

/** Random numbers that are the same on every run (mulberry32). */
export function seededRandom(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296
  }
}

/** Parts of speech in the order of a simple sentence. Common words repeat often, as they do in meetings. */
const SENTENCE = [
  ['では', 'えっと', 'まず', 'それで', 'はい', '次に', 'あの', 'ただ'],
  ['会議', '資料', '予算', 'お客様', 'デザイン', '開発', '来週', '録音', 'テスト', '画面', '案内文', '担当者'],
  ['は', 'が', 'を', 'に', 'の', 'も'],
  ['火曜日', '最初', '全員', '三つ', '今日', '前回', '新機能', '水曜日', '二回', 'もう一度'],
  ['まで', 'に', 'で', 'から', 'の'],
  ['確認', '共有', '準備', '変更', '説明', '用意', '相談', '報告'],
  ['します', 'しました', 'してください', 'したいです', 'しています', 'できます', 'でしょうか'],
]

const LETTER_MS = 130

/**
 * Invents the words of a meeting of any length, for tests and benchmarks.
 * The words have times like real speech, but the sentences mean nothing.
 */
export function syntheticMeeting(durationMs: number, { seed = 1, speakers = 4 } = {}): SpokenWord[] {
  const random = seededRandom(seed)
  const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!
  const words: SpokenWord[] = []
  let clock = 500
  let speaker = 0
  while (clock < durationMs) {
    speaker = (speaker + 1 + Math.floor(random() * (speakers - 1))) % speakers
    const sentences = 1 + Math.floor(random() * 5)
    for (let sentence = 0; sentence < sentences && clock < durationMs; sentence += 1) {
      for (const [index, part] of SENTENCE.entries()) {
        if (index === 0 && random() < 0.5) continue
        const text = pick(part)
        const endMs = clock + Math.round(text.length * LETTER_MS * (0.8 + random() * 0.4))
        words.push({ text, startMs: clock, endMs, speaker: `voice${speaker}` })
        clock = endMs + (random() < 0.15 ? Math.round(random() * 300) : 0)
      }
      words.at(-1)!.text += '。'
      clock += 200 + Math.round(random() * 600)
    }
  }
  return words
}
