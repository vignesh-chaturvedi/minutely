const ja = {
  language: '言語',
  tagline: '会議の文字起こしを、みんなで同時に編集できるエディターです。',
  openSample: 'サンプルの会議録を開く',
  sampleNote: '同じページを別のウィンドウでも開くと、共同編集を試せます。開発中のため、編集内容はまだ保存されません。',
  home: 'Minutely ホーム',
  loading: '会議録を読み込んでいます',
  editor: '会議録の本文',
  untitled: '無題の会議録',
  unknownSpeaker: '話者不明',
  yourName: '表示名',
  participants: (count: number) => `参加者 ${count}人`,
  you: 'あなた',
  status: {
    connecting: '接続しています',
    online: 'オンライン',
    offline: 'オフライン',
    refused: '同期停止',
  },
  offlineNote: '編集を続けられます。接続が戻ると、変更が自動で同期されます。',
  unreachable: 'サーバーに接続できません。自動で再試行しています。',
  outdated: 'このページは古いバージョンです。再読み込みすると、編集を続けられます。',
  tooLarge: '変更が大きすぎるため、同期できませんでした。再読み込みしてください。',
  refused: '同期が停止しました。再読み込みしてください。',
  reload: '再読み込み',
  notFound: 'ページが見つかりません。',
}

export type Messages = typeof ja

const en: Messages = {
  language: 'Language',
  tagline: 'An editor for meeting transcripts that several people can use at the same time.',
  openSample: 'Open the sample transcript',
  sampleNote: 'Open the same page in a second window to try editing together. This is an early version, so edits are not saved yet.',
  home: 'Minutely home',
  loading: 'Loading the transcript',
  editor: 'Transcript text',
  untitled: 'Untitled transcript',
  unknownSpeaker: 'Unknown speaker',
  yourName: 'Your name',
  participants: (count) => (count === 1 ? '1 person here' : `${count} people here`),
  you: 'you',
  status: {
    connecting: 'Connecting',
    online: 'Online',
    offline: 'Offline',
    refused: 'Not syncing',
  },
  offlineNote: 'You can keep editing. Your changes sync when the connection returns.',
  unreachable: 'Can’t reach the server. Trying again automatically.',
  outdated: 'This page is out of date. Reload it to keep editing.',
  tooLarge: 'The change was too large to sync. Reload the page.',
  refused: 'Syncing has stopped. Reload the page.',
  reload: 'Reload',
  notFound: 'Page not found.',
}

export const messages = { ja, en }
export type Locale = keyof typeof messages

export function toLocale(value: string | undefined): Locale {
  return value === 'en' ? 'en' : 'ja'
}
