const FIRST_DELAY_MS = 250
const LONGEST_DELAY_MS = 10_000

/**
 * How long to wait before reconnecting. The wait doubles with every failure. Half
 * of it is random, so that after a server restart clients don't all return at once.
 */
export function reconnectDelay(failures: number, random: () => number): number {
  const longest = Math.min(FIRST_DELAY_MS * 2 ** (failures - 1), LONGEST_DELAY_MS)
  return longest / 2 + random() * (longest / 2)
}
