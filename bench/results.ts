import { writeFileSync } from 'node:fs'
import { cpus, platform } from 'node:os'

/** The value that a given share of the samples does not exceed. */
export function percentile(sorted: readonly number[], share: number): number {
  const value = sorted[Math.ceil(sorted.length * share) - 1]
  if (value === undefined) throw new Error('there are no samples')
  return value
}

export const round = (value: number): number => Math.round(value * 100) / 100

/** Saves a result with the machine it came from, so that the README can cite it. */
export function saveResult(name: string, result: object): void {
  const machine = { cpu: cpus()[0]?.model, platform: platform(), node: process.version }
  const file = new URL(`./results/${name}.json`, import.meta.url)
  writeFileSync(file, `${JSON.stringify({ measuredOn: new Date().toISOString().slice(0, 10), machine, ...result }, null, 2)}\n`)
}
