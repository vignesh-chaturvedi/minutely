# Comparing transcription services

This measures how many letters a service gets wrong, and how much speech it gives to the wrong speaker. It
uses the same code as the app. It has not been run on the real clips yet, so there are no results.

The recordings are made from the Japanese part of Mozilla Common Voice: sentences that people read aloud, one
by one, here by four people in turns. That is easier than a meeting, where people interrupt each other. So the
results can compare services, but they do not tell how well a real meeting would go.

1. Get the [dataset](https://mozilladatacollective.com/datasets/cmxnwzlnc00ft07o0gn7dcb60) (14.7 GB, free
   account) and unpack it. Its terms do not allow sharing the clips elsewhere, so this repository only keeps the
   list of the clips it uses.
2. Install ffmpeg, and build the two recordings:

   ```bash
   node bench/accuracy/build.ts path/to/dataset 10
   node bench/accuracy/build.ts path/to/dataset 180
   ```

3. Put the keys in `.env.local` and run `pnpm bench:accuracy`. Services without a key are left out. What they
   answer is kept in `.accuracy`, so another run costs nothing.

| Measure | Meaning |
| --- | --- |
| Character error rate | Letters that are wrong, missing or too many, as a share of what was read. Punctuation and spaces do not count |
| Wrong speaker | Share of the recognised speech, in time, that belongs to someone else. Each person is paired with the speaker label that fits best over the whole recording |
