# Minutely

A real-time collaborative editor for meeting transcripts. Several people edit one transcript at the
same time, the audio stays in sync with the text, and an AI drafts the summary and action items.

会議の文字起こしを、複数人で同時に編集できるエディターです。音声とテキストを同期し、要約とアクション
アイテムの下書きを AI が作成します。

**Status:** early development. The workspace, tests and CI are in place. The editor comes next.

## Run it

You need Node.js 24.12 or newer, pnpm 12, and Java 21 or newer for the Firebase emulators.
No cloud account is needed.

```bash
pnpm install
pnpm dev
```

The web app runs on http://localhost:3000 and the sync server on http://localhost:1234.

## Check it

```bash
pnpm check
```

This runs everything CI runs. The first run also downloads Chromium and the emulators.

| Command | What it checks |
| --- | --- |
| `pnpm check:static` | Lint, types, unit tests, and writing rules for docs and commit messages |
| `pnpm test:emulators` | Security rules and server access against local Firestore, Auth and Storage |
| `pnpm test:e2e` | The production build in Chromium |

## Layout

| Path | Contents |
| --- | --- |
| `apps/web` | Next.js app |
| `apps/sync` | Node.js sync server |
| `packages/protocol` | Types and constants shared by the browser and the server |
| `firebase` | Security rules and their tests |
| `e2e` | Playwright tests |
| `scripts` | Repository checks |

## Licence

[MIT](LICENSE)
