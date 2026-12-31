/**
 * Runs every scenario of e2e/composition.spec.ts many times, without the composition gate
 * and with it. The scenarios use the same random numbers both times. A run is correct when
 * both people end up with exactly the right text, and no conversion was interrupted.
 */
import { spawnSync } from 'node:child_process'
import { percentile, round, saveResult } from './results.ts'

const RUNS = 20
const GOAL_P95_MS = 100
/** Tagged @scenario in that file. */
const SCENARIOS = 12

interface Suite {
  suites?: Suite[]
  specs: {
    title: string
    tests: { results: { status: string }[]; annotations: { type: string; description?: string }[] }[]
  }[]
}

const specsOf = (suite: Suite): Suite['specs'] => [...suite.specs, ...(suite.suites ?? []).flatMap(specsOf)]

function run(gate: 'off' | 'on') {
  const args = ['exec', 'playwright', 'test', 'composition', '--grep', '@scenario', '--trace', 'off']
  const { stdout } = spawnSync('pnpm', [...args, '--repeat-each', String(RUNS), '--reporter', 'json'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, COMPOSITION_GATE: gate },
    encoding: 'utf8',
    maxBuffer: 1024 ** 3,
  })
  const report = JSON.parse(stdout.slice(stdout.indexOf('\n{') + 1)) as { suites: Suite[] }
  const correct: Record<string, number> = {}
  const delays: number[] = []
  for (const { title, tests } of report.suites.flatMap(specsOf)) {
    correct[title] ??= 0
    for (const { results, annotations } of tests) {
      if (results.at(-1)?.status === 'passed') correct[title] += 1
      for (const { type, description } of annotations) if (type === 'delayMs') delays.push(Number(description))
    }
  }
  return { correct, delays: delays.sort((a, b) => a - b) }
}

const off = run('off')
const on = run('on')
const total = (correct: Record<string, number>) => Object.values(correct).reduce((sum, count) => sum + count, 0)

const result = {
  runsPerScenario: RUNS,
  runs: RUNS * Object.keys(on.correct).length,
  correctWithoutGate: total(off.correct),
  correctWithGate: total(on.correct),
  scenarios: Object.fromEntries(
    Object.keys(on.correct).map((title) => [title, { withoutGate: off.correct[title], withGate: on.correct[title] }]),
  ),
  waitingEditsAppearMs: {
    samples: on.delays.length,
    p50: round(percentile(on.delays, 0.5)),
    p95: round(percentile(on.delays, 0.95)),
  },
}
console.log(result)
if (Object.keys(on.correct).length !== SCENARIOS) throw new Error('some scenarios did not run')
if (result.correctWithGate !== result.runs) throw new Error('some runs went wrong with the gate')
if (result.waitingEditsAppearMs.p95 > GOAL_P95_MS) throw new Error(`p95 is over ${GOAL_P95_MS} ms`)
saveResult('ime', result)
