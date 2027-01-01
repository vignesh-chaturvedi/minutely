import { addParagraphs, guestToken } from '../apps/sync/src/testing.ts'
import { expect, test, type Person } from './fixtures.ts'

const KEYS = 20
const SAMPLE_PARAGRAPHS = 10
const ADDED_PARAGRAPHS = 500

/**
 * ProseMirror and Yjs look at every paragraph for each key, which takes about 34 calls.
 * When React drew the paragraphs it was 71, and typing in a long meeting was slow.
 */
const MAX_CALLS_PER_PARAGRAPH = 45

/** How many functions the app calls for each key. Unlike a time, this is the same on every computer. */
async function callsPerKey({ page, placeCaret }: Person): Promise<number> {
  await placeCaret('テストはいつから', 6)
  const devtools = await page.context().newCDPSession(page)
  await devtools.send('Profiler.enable')
  await devtools.send('Profiler.startPreciseCoverage', { callCount: true, detailed: false })
  for (let key = 0; key < KEYS; key += 1) await page.keyboard.press('a')
  await expect(page.locator('.segment-text', { hasText: 'a'.repeat(KEYS) })).toHaveCount(1)
  const { result } = await devtools.send('Profiler.takePreciseCoverage')
  await devtools.detach()
  // Playwright runs scripts in the page as well.
  const ours = result.filter(({ url }) => url.includes('/_next/'))
  const calls = ours.flatMap(({ functions }) => functions.map(({ ranges }) => ranges[0]!.count))
  return calls.reduce((sum, count) => sum + count, 0) / KEYS
}

test('the work for each key stays small in a long transcript', async ({ room, join }) => {
  const person = await join('佐藤')
  const inShort = await callsPerKey(person)
  await addParagraphs(process.env.E2E_SYNC_SERVER!, await guestToken(), room, ADDED_PARAGRAPHS)
  await expect(person.page.locator('.segment')).toHaveCount(SAMPLE_PARAGRAPHS + ADDED_PARAGRAPHS)
  const inLong = await callsPerKey(person)

  expect(inShort).toBeGreaterThan(0)
  expect((inLong - inShort) / ADDED_PARAGRAPHS).toBeLessThan(MAX_CALLS_PER_PARAGRAPH)
})
