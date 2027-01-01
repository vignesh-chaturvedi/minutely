/**
 * Plays a recording for a minute in a real browser, and counts what that does to the editor.
 * The test is the one in e2e/recording.spec.ts that also runs on every push, for a shorter time.
 */
import { runBrowserTests } from './browser-tests.ts'
import { percentile, round, saveResult } from './results.ts'

const SECONDS = 60

const specs = runBrowserTests(['recording', '--grep', 'playing marks each word'], { PLAYBACK_SECONDS: String(SECONDS) })
const [test] = specs.flatMap(({ tests }) => tests)
const report = test?.annotations.find(({ type }) => type === 'playback')?.description
if (test?.results.at(-1)?.status !== 'passed' || !report) throw new Error('the test did not pass')

const { transactions, mutations, delays } = JSON.parse(report) as Record<'transactions' | 'mutations', number> & { delays: number[] }
delays.sort((a, b) => a - b)
const result = {
  seconds: SECONDS,
  editorUpdates: transactions,
  pageChanges: mutations,
  wordsMarked: delays.length,
  markedAfterWordStartsMs: { p50: round(percentile(delays, 0.5)), p95: round(percentile(delays, 0.95)) },
}
console.log(result)
saveResult('playback', result)
