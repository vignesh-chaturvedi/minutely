import { expect, test } from 'vitest'
import { reconnectDelay } from './backoff.ts'

test('the longest wait doubles with each failure and stops at 10 seconds', () => {
  const longest = [1, 2, 3, 4, 5, 6, 7, 50].map((failures) => reconnectDelay(failures, () => 1))
  expect(longest).toEqual([250, 500, 1_000, 2_000, 4_000, 8_000, 10_000, 10_000])
})

test('half of the wait is random', () => {
  expect(reconnectDelay(3, () => 0)).toBe(500)
  expect(reconnectDelay(3, () => 0.5)).toBe(750)
})
