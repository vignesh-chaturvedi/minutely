# Minutely

A real-time collaborative editor for meeting transcripts. Several people edit one transcript at the
same time, the audio stays in sync with the text, and an AI drafts the summary and action items.

会議の文字起こしを、複数人で同時に編集できるエディターです。音声とテキストを同期し、要約とアクション
アイテムの下書きを AI が作成します。

**Status:** early development. Several people can edit one transcript live, through a sync server written
for this project. Edits are saved in Firestore, work without a connection, and merge when it returns.
Typing Japanese is safe while others edit the same paragraph. An uploaded recording becomes a transcript with
speakers, and every word in it plays the audio. Typing stays fast in a 3-hour meeting. The AI summary comes next.

## Run it

You need Node.js 24.12 or newer, pnpm 12, and Java 21 or newer for the Firebase emulators.
No cloud account is needed.

```bash
pnpm install
pnpm dev
```

Open http://localhost:3000, create a sample transcript, and open its link in a second browser. Everyone
starts as a guest. Signing in with Google goes to a local stand-in, so any made-up account works.
Transcripts and accounts stay in `.emulator-data` when you stop with Ctrl-C. The local sign-in service
ends every session when it restarts, so sign in again to see your list. Links work either way.

To add recordings, copy [.env.example](.env.example) to `.env.local` and put in a key of
[ElevenLabs](https://elevenlabs.io) or [AmiVoice](https://acp.amivoice.com). `TRANSCRIBER=fixture` works without
a key: every recording then gets the same one-minute meeting.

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

## How saving works

"Saved" on the page means that Firestore has confirmed every edit made in that window.

1. The server collects the edits of a room for up to two seconds and adds them to a log in Firestore as
   one entry. Then it tells each browser how many of its messages are now saved.
2. After 200 entries or 512 KiB, the server writes the whole document as a snapshot, in pieces of at most
   900 KiB, because Firestore refuses documents over 1 MiB. One transaction switches to the new snapshot.
   Only then are the old entries deleted, and only those that the snapshot contains.
3. Opening a transcript reads the snapshot and every entry that is left. The order does not matter, and
   reading an edit twice is harmless, so a crash at any step leaves a readable document. Two servers can
   even save the same transcript at once.

The browser keeps its own copy in IndexedDB. Edits made without a connection go there, survive closing the
tab, and reach the server on the next visit.

## How Japanese input stays intact

To write 会議, you type `kaigi`, see かいぎ underlined, and pick the kanji. Until you do, the text belongs to
the input method (IME). If an edit by someone else redraws that text, the browser forgets the conversion, and
the unfinished letters stay behind, for example `kかかいかいgかいぎ会議`. This is an
[open problem in TipTap](https://github.com/ueberdosis/tiptap/issues/8817).

1. While a conversion is open, the [composition gate](apps/web/lib/composition-gate.ts) makes everything that
   others do wait in the sync client. About 30 ms after the conversion ends, it all arrives.
2. Your unfinished letters wait too. Otherwise someone who splits the paragraph would copy half a word into
   the new one. Others see each word when you have picked it.
3. If someone splits or joins the paragraph in the meantime, Yjs would leave your word behind or delete it, so
   the gate puts it back where you wrote it.

Two more problems of the Yjs binding showed up on the way, and they affect every language. When someone splits
the paragraph you are writing in, your caret jumps to the wrong half, so the editor
[follows your place in the text](apps/web/lib/keep-place.ts) itself. When two people start the same empty
paragraph, letters can end up in it twice, so
[every new paragraph gets its shared text at once](packages/transcript/src/document.ts).

The automated tests type through real conversion stages, but only Chromium offers that, and without a
candidate window. The macOS input method in Chrome and Safari is [checked by hand](docs/ime-check.md).

## How a recording becomes a transcript

1. The browser sends the file straight to Cloud Storage, with a link that the server hands out for one upload.
2. The server gives it to a transcription service. ElevenLabs and AmiVoice sit behind
   [one interface](apps/sync/src/transcription/transcriber.ts). On a public server, ElevenLabs fetches the
   file itself and calls back when it is done, with a signature that the server checks.
3. The raw answer is saved under the checksum of the audio, so a retry or a second upload of the same file is
   not paid for again. A job that runs at the service while the server restarts is picked up afterwards. Only
   without the callback, when ElevenLabs answers on an open connection, can a restart or a lost connection
   cost the answer.
4. The words become paragraphs, which arrive in the document like any other edit. Their times go into a
   separate file, because they never change and would make every document heavier. ElevenLabs times every
   Japanese letter on its own, so those are first put together into words.

If the service fails for a moment, the server tries again by itself. If it fails for good, the page says why
and the owner can start it again.

## How words keep their times

People correct a transcript, so after a while its words are no longer the ones that were recorded. The editor
does not store a time in every word, which would slow down typing and get lost when text is retyped. Instead,
[the lookup](packages/transcript/src/timing.ts) compares a paragraph and its neighbours with the original words
when someone clicks, and finds the word that the click belongs to. That also works after paragraphs were
split, joined or rewritten.

During playback the current word is marked with a
[CSS highlight](https://developer.mozilla.org/docs/Web/API/CSS_Custom_Highlight_API). It paints over the text and
changes neither the page nor the document, so nothing renders and nobody's typing is disturbed.

| Key | Action |
| --- | --- |
| Alt+K (Mac: Option+K) | Play or pause |
| Alt+J | Back 5 seconds |
| Alt+L | Forward 5 seconds |

A click on a word moves the recording there. A click on the time of a paragraph plays it. A click on a
speaker's name renames them everywhere, or gives that one paragraph to someone else.

## How typing stays fast

A meeting of 3 hours has 1,369 paragraphs here, with about 68,000 characters. The benchmark opens it in Chromium with
the processor slowed down 4 times, plays the recording, lets a second person type three paragraphs below, and types
60 letters. The three versions take turns, for five rounds.

| | Before | Labels without React | Also with separate layout |
| --- | --- | --- | --- |
| From a key to the screen, p50 | 46.7 ms | 28.1 ms | 24.1 ms |
| From a key to the screen, p95 | 66.8 ms | 39.5 ms | 34.7 ms |
| Work in the page for each key | 73.0 ms | 43.6 ms | 32.8 ms |
| Someone else's edit to the screen, p95 | 43.0 ms | 20.7 ms | 17.7 ms |
| From opening the page until typing works | 1,096 ms | 744 ms | 734 ms |
| Memory of the page | 26.7 MB | 11.5 MB | 11.4 MB |
| Elements on the page | 11,030 | 8,292 | 8,292 |

1. **Labels without React.** The speaker and time above each paragraph were React components, which is the usual way
   in TipTap. Every key made React update, and before each update it searches the whole text for the selection. Now
   [plain code](apps/web/lib/segment-views.ts) draws the labels.
2. **Separate layout.** `contain: layout style` tells the browser that one paragraph cannot move what is inside
   another. It no longer prepares all of them again for each key.

`content-visibility: auto` was tried and left out. It saved painting, but made the layout so much slower that nothing
was gained.

Someone else's edit never blocked the page for more than 50 ms, before or after. A meeting of 6 hours still takes
69.3 ms at p95, down from 471.5 ms, because ProseMirror and Yjs look at every paragraph for each key.

Times differ between computers, so [the automatic test](e2e/typing.spec.ts) counts function calls instead. Each
paragraph in the transcript may add at most 45 calls to a key. It is about 34 now, and was about 71 before.

To repeat the comparison, build the old versions next to this one:

```bash
git worktree add ../minutely-before perf-baseline
git worktree add ../minutely-labels 278ea1e
(cd ../minutely-before && pnpm install && pnpm --filter @minutely/web build)
(cd ../minutely-labels && pnpm install && pnpm --filter @minutely/web build)
pnpm --filter @minutely/web build
pnpm with-emulators "node bench/typing.ts 3 typing before=../minutely-before labels=../minutely-labels after=."
```

## Who can do what

Everyone has a Firebase account, and starts as an anonymous guest. The owner of a transcript chooses what
its link allows: editing, viewing or nothing. The server checks this for every message, and a change
applies at once to everyone who is connected. Browsers never talk to Firestore: its rules refuse everything.

## Known limits

- The page itself needs a connection to open. Once open, it keeps working without one.
- The offline copy stays in the browser after signing out.
- Japanese input in Safari has no automated test, and the check by hand has not been done yet.
- Nobody has measured yet how accurate the transcription is. The [comparison](bench/accuracy) is written, but it
  needs a key for each service and the test clips, which everyone has to download themselves.
- ElevenLabs has been tried only with a short recording of two computer voices, and without the callback.
  AmiVoice has not been tried at all, only with saved answers in the form that its documentation shows.
- Without a connection the text can be edited, but the recording does not play.
- The typing times come from one computer. An earlier run there was slower for every version, for an unknown
  reason, and gave a p95 of 52.4 ms for the current one. Spell checking is not part of the benchmark, because the
  browser it uses has no spell checker.
- Someone who loses the right to edit while offline loses the edits that were not saved yet. The page says so.

## Measured

| What | Result | How to repeat it |
| --- | --- | --- |
| Official Yjs client on this server, and this client on the official server | 20 of 20 cases pass | `pnpm static:unit` |
| Three clients editing at random, with delays, repeated messages and disconnects | 1,000 of 1,000 runs end identical | `pnpm static:unit` |
| Two browsers typing in one paragraph at once | Same text within 1 second | `pnpm with-emulators "pnpm test:e2e"` |
| Two browsers offline, 50 edits each in the same paragraph, then reconnecting | 20 of 20 runs end identical, with every edit present | `pnpm with-emulators "pnpm test:e2e"` |
| Japanese typed while someone else edits the paragraph: 12 situations, 20 runs each | 240 of 240 runs correct. Without the composition gate, 88 of 240 | `pnpm bench:ime` |
| Time from the end of a conversion until waiting edits show up | p50 37.3 ms, p95 42.9 ms | `pnpm bench:ime` |
| Clicking 200 words that nobody touched, after 500 random edits, in 20 made-up meetings of 10 minutes | 98.45% land within 150 ms of the word, 96.5% in the worst meeting | `pnpm bench:word-times` |
| The same for meetings of 1 and 3 hours | 100% | `pnpm bench:word-times` |
| Typing in a 3-hour meeting, with the processor slowed down 4 times: from a key to the screen | p50 24.1 ms, p95 34.7 ms. [Before](#how-typing-stays-fast): 46.7 and 66.8 ms | `pnpm bench:typing` |
| The same for a meeting of 6 hours | p50 45.3 ms, p95 69.3 ms. Before: 227.6 and 471.5 ms | `bench/typing.ts` with `6` |
| Playing for 60 seconds, with 164 words marked | 0 editor updates, 0 changes to the text on the page | `pnpm bench:playback` |
| Time from the start of a word until it is marked | p50 7.9 ms, p95 16.4 ms | `pnpm bench:playback` |
| Server killed at a random moment, 100 times | 0 edits lost that were shown as saved | `pnpm with-emulators "pnpm test:emulators"` |
| Crash before and after each step of writing a snapshot | Document readable every time | `pnpm with-emulators "pnpm test:emulators"` |
| 100 edits sent by someone who may only view | 0 accepted | `pnpm static:unit` |
| Four people typing without a pause for ten minutes | 1,782 log entries an hour, plus 12 writes and 1,200 deletes for snapshots | `pnpm bench:writes` |
| Opening a document of 2.4 MB, stored in 3 pieces | p50 49 ms, p95 86 ms | `pnpm bench:storage` |
| 20 people, one edit a second each: time for an edit to reach another person | p50 2.39 ms, p95 4.98 ms | `pnpm bench:load` |

The rows with a `pnpm bench` command come from [bench/results](bench/results): one Apple M2, with the server, the
clients and the Firestore emulator on the same computer. They do not include any network, and a real Firestore
is slower.

## Check it

```bash
pnpm check
```

This runs everything CI runs, and also works while `pnpm dev` is open. The first run downloads Chromium and
the emulators.

| Command | What it checks |
| --- | --- |
| `pnpm check:static` | Lint, types, unit tests, and writing rules for docs and commit messages |
| `pnpm test` | Everything that needs the emulators: both rows below |
| `pnpm with-emulators "pnpm test:emulators"` | Saving, crashes, security rules and sign-in against local Firestore, Auth and Storage |
| `pnpm with-emulators "pnpm test:e2e"` | The production build, with several people in separate Chromium windows |

## Layout

| Path | Contents |
| --- | --- |
| `apps/web` | Next.js app |
| `apps/sync` | Node.js sync server, saving in Firestore, and transcription |
| `packages/protocol` | The messages between the browser and the server, and the roles |
| `packages/sync-client` | The browser side of syncing: connecting, reconnecting, presence, and knowing what is saved |
| `packages/transcript` | The document format, its editing rules, the times of its words and a sample |
| `bench` | Benchmarks and their saved results |
| `firebase` | Security rules, indexes and their tests |
| `e2e` | Playwright tests |
| `scripts` | Repository checks |

## Licence

[MIT](LICENSE)
