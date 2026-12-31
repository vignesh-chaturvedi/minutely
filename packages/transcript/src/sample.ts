import type { SectionBlock, SegmentBlock, Transcript } from './document.ts'

const lines: [speakerId: string, seconds: number, text: string][] = [
  ['sato', 6, 'おはようございます。それでは、来週の新機能リリースについて定例会議を始めます。'],
  ['tanaka', 9, '開発の状況ですが、共同編集の部分はほぼ完成しています。残っているのは、通信が切れたときの動作確認だけです。'],
  ['suzuki', 7, 'デザインのほうは、スマートフォンの表示を直しています。水曜日には終わる見込みです。'],
  ['sato', 5, 'ありがとうございます。テストはいつから始められそうですか。'],
  ['tanaka', 8, '木曜日の午前中から始めたいです。録音データを三種類ほど用意してもらえると助かります。'],
  ['suzuki', 4, 'では、私が水曜日までに準備しておきます。'],
]

const closing: typeof lines = [
  ['sato', 6, '次に、お客様への案内文です。田中さん、下書きをお願いできますか。'],
  ['tanaka', 5, '分かりました。火曜日の夕方までに共有します。'],
  ['suzuki', 6, '画面の画像が必要でしたら、最新のものをお送りします。'],
  ['sato', 7, '助かります。それでは、木曜日にもう一度状況を確認しましょう。お疲れさまでした。'],
]

function build(): Transcript {
  let clock = 0
  let count = 0
  const toSegments = (group: typeof lines): SegmentBlock[] =>
    group.map(([speakerId, seconds, text]) => {
      const startMs = clock
      clock += seconds * 1000
      count += 1
      return { type: 'segment', segmentId: `s${count}`, speakerId, startMs, endMs: clock, text }
    })
  const section = (title: string): SectionBlock => ({ type: 'section', title })

  return {
    title: '新機能リリース定例会議',
    speakers: { sato: { name: '佐藤' }, tanaka: { name: '田中' }, suzuki: { name: '鈴木' } },
    blocks: [
      section('進捗の確認'),
      ...toSegments(lines),
      section('お客様への案内'),
      ...toSegments(closing),
    ],
  }
}

/** A short, invented meeting, used until recordings can be imported. */
export const sampleTranscript = build()
