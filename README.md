# Minutely

A real-time collaborative editor for meeting transcripts. Several people edit one transcript at the
same time, the audio stays in sync with the text, and an AI drafts the summary and action items.

会議の文字起こしを、複数人で同時に編集できるエディターです。音声とテキストを同期し、要約とアクション
アイテムの下書きを AI が作成します。

**Status:** early development. Several people can edit one transcript live, through a sync server written
for this project. Saving, Japanese input handling, audio and the AI summary come next.

## Run it

You need Node.js 24.12 or newer, pnpm 12, and Java 21 or newer for the Firebase emulators.
No cloud account is needed.

```bash
pnpm install
pnpm dev
```

Open http://localhost:3000/t/demo in two windows and type in both. Every address under `/t/` is its own
copy of a sample meeting. Nothing is saved yet: a transcript disappears ten minutes after the last person
leaves, or when the server stops.

## How syncing works

The transcript is a [Yjs](https://yjs.dev) document, edited with [TipTap](https://tiptap.dev). Each
paragraph knows its speaker and its time in the recording. The server and the browser client are written
here and speak the standard Yjs protocol:

1. On connecting, each side says what it already has.
2. Each side answers with what the other is missing. Offline edits arrive this way.
3. From then on, every edit is one small message, sent to everyone else in the room.
4. Names and carets travel separately and are never part of the document.

The server pings every 30 seconds, limits message sizes, disconnects anyone who falls more than 8 MiB
behind, and refuses pages with an older document format. The client reconnects with growing, random
delays, and notices a dead connection even when the browser still reports it as open.

## Measured

| What | Result | How to repeat it |
| --- | --- | --- |
| Official Yjs client on this server, and this client on the official server | 20 of 20 cases pass | `pnpm static:unit` |
| Three clients editing at random, with delays, repeated messages and disconnects | 1,000 of 1,000 runs end identical | `pnpm static:unit` |
| Two browsers typing in one paragraph at once | Same text within 1 second | `pnpm test:e2e` |
| 20 people, one edit a second each: time for an edit to reach another person | p50 1.71 ms, p95 3.49 ms | `pnpm bench:load` |

The last row comes from [bench/results/load.json](bench/results/load.json): one Apple M2, with the server
and all clients on the same computer, so it does not include any network.

## Check it

```bash
pnpm check
```

This runs everything CI runs. The first run also downloads Chromium and the emulators.

| Command | What it checks |
| --- | --- |
| `pnpm check:static` | Lint, types, unit tests, and writing rules for docs and commit messages |
| `pnpm test:emulators` | Security rules and server access against local Firestore, Auth and Storage |
| `pnpm test:e2e` | The production build, with two people in separate Chromium windows |

## Layout

| Path | Contents |
| --- | --- |
| `apps/web` | Next.js app |
| `apps/sync` | Node.js sync server |
| `packages/protocol` | The messages between the browser and the server |
| `packages/sync-client` | The browser side of syncing: connecting, reconnecting and presence |
| `packages/transcript` | The document format, its editing rules and a sample |
| `bench` | Benchmarks and their saved results |
| `firebase` | Security rules and their tests |
| `e2e` | Playwright tests |
| `scripts` | Repository checks |

## Licence

[MIT](LICENSE)
