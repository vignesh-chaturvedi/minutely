import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { findAttribution, findEmDashes, type Problem } from './writing-rules.ts'

function git(...args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

/** Every commit reachable from HEAD, or none in a repository without commits. */
function commits(): { hash: string; message: string }[] {
  if (git('rev-list', '--all', '--max-count=1') === '') return []
  return git('log', '--format=%h%x00%B%x01')
    .split('\x01')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [hash = '', message = ''] = entry.split('\x00')
      return { hash, message }
    })
}

const documents = git('ls-files', '-z', '--cached', '--others', '--exclude-standard', '*.md', '*.html')
  .split('\0')
  .filter((file) => file !== '' && existsSync(file))

const problems: Problem[] = [
  ...documents.flatMap((file) => findEmDashes(file, readFileSync(file, 'utf8'))),
  ...commits().flatMap(({ hash, message }) => [
    ...findAttribution(`commit ${hash}`, message),
    ...findEmDashes(`commit ${hash}`, message),
  ]),
]

const pullRequest = process.env.PULL_REQUEST_TEXT
if (pullRequest) {
  problems.push(
    ...findAttribution('pull request', pullRequest),
    ...findEmDashes('pull request', pullRequest),
  )
}

for (const { where, message } of problems) console.error(`${where} ${message}`)
if (problems.length > 0) process.exit(1)
console.log(`writing: ${documents.length} documents and all commit messages are clean`)
