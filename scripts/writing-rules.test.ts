import { describe, expect, test } from 'vitest'
import { findAttribution, findEmDashes } from './writing-rules.ts'

describe('findEmDashes', () => {
  test('reports the line of each em dash', () => {
    const text = 'fine\nnot \u2014 fine\n<p>also not &mdash; fine</p>'
    expect(findEmDashes('README.md', text).map((problem) => problem.where)).toEqual([
      'README.md:2',
      'README.md:3',
    ])
  })

  test('allows hyphens, minus signs and the Japanese long vowel mark', () => {
    expect(findEmDashes('README.md', 'real-time, 5 - 3, エディター')).toEqual([])
  })
})

describe('findAttribution', () => {
  test.each([
    'feat: add editor\n\nCo-Authored-By: Someone <someone@example.com>',
    'feat: add editor\n\nSigned-off-by: Someone <someone@example.com>',
    'feat: add editor\n\nGenerated with a tool',
    'feat: add editor \u{1F916}',
  ])('rejects %j', (message) => {
    expect(findAttribution('commit', message)).toHaveLength(1)
  })

  test('allows an ordinary message', () => {
    const message = 'perf: reduce typing latency\n\nParagraphs are now plain DOM nodes.'
    expect(findAttribution('commit', message)).toEqual([])
  })
})
