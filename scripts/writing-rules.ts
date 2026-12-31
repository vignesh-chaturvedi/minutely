export interface Problem {
  where: string
  message: string
}

const EM_DASH = /\u2014|&mdash;|&#8212;|&#x2014;/i

const ATTRIBUTION = [
  /^\s*[a-z][a-z-]*-by:/im,
  /\bgenerated (with|by|using)\b/i,
  /\u{1F916}/u,
]

/** Finds em dashes in prose. Line numbers start at 1. */
export function findEmDashes(file: string, text: string): Problem[] {
  return text.split('\n').flatMap((line, index) =>
    EM_DASH.test(line) ? [{ where: `${file}:${index + 1}`, message: 'contains an em dash' }] : [],
  )
}

/** Finds attribution lines, such as co-author trailers, in a commit or pull request message. */
export function findAttribution(where: string, message: string): Problem[] {
  return ATTRIBUTION.some((pattern) => pattern.test(message))
    ? [{ where, message: 'contains an attribution line' }]
    : []
}
