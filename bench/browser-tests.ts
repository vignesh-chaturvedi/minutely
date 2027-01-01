import { spawnSync } from 'node:child_process'

interface Spec {
  title: string
  tests: { results: { status: string }[]; annotations: { type: string; description?: string }[] }[]
}

interface Suite {
  suites?: Suite[]
  specs: Spec[]
}

const specsOf = (suite: Suite): Spec[] => [...suite.specs, ...(suite.suites ?? []).flatMap(specsOf)]

/** Runs some of the browser tests, and returns what each of them reported. */
export function runBrowserTests(args: string[], env: Record<string, string>): Spec[] {
  const command = ['exec', 'playwright', 'test', ...args, '--trace', 'off', '--reporter', 'json']
  const { stdout } = spawnSync('pnpm', command, {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, ...env },
    encoding: 'utf8',
    maxBuffer: 1024 ** 3,
  })
  const report = JSON.parse(stdout.slice(stdout.indexOf('\n{') + 1)) as { suites: Suite[] }
  return report.suites.flatMap(specsOf)
}
