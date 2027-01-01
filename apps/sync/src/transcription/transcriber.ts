import type { RecordingProblem } from '@minutely/protocol'
import type { SpokenWord } from '@minutely/transcript/recording'
import { Agent, errors, fetch, type RequestInit, type Response } from 'undici'

export interface Audio {
  /** The transcript it belongs to. */
  transcriptId: string
  contentType: string
  /** Returns a link that the service can read the file from. */
  link(): Promise<string>
  read(): Promise<Buffer>
}

/**
 * A speech-to-text service.
 *
 * Results are passed around exactly as the service sent them, and saved like that. If we
 * ever read them wrongly, they can be read again without paying for the same audio twice.
 */
export interface Transcriber {
  /** The service and its model. Results are saved under this name. */
  readonly name: string
  /** Whether it sends the result of a job to us, so that nobody has to wait for it. */
  readonly callsBack: boolean
  /** Starts a job, or transcribes the file right away. The signal ends a long request. */
  start(audio: Audio, signal: AbortSignal): Promise<{ jobId: string } | { result: unknown }>
  /** Returns the result of a job, or null while it is still running. */
  collect(jobId: string): Promise<unknown>
  /** Reads the words out of a result. */
  words(result: unknown): SpokenWord[]
  /** Reads what the service sent to us. Returns null if it is not really from the service. */
  receive?(body: string, signature: string | undefined): Callback | null
}

export type Callback = { transcriptId: string } & ({ result: unknown } | { problem: RecordingProblem })

export class TranscriptionError extends Error {
  readonly problem: RecordingProblem
  /** Whether the same request can work a moment later. */
  readonly isTemporary: boolean

  constructor(problem: RecordingProblem, message: string, { isTemporary = false } = {}) {
    super(message)
    this.problem = problem
    this.isTemporary = isTemporary
  }
}

/** How long a service may take to answer a request that holds the whole recording. */
const LONGEST_ANSWER_MS = 60 * 60_000

/**
 * For requests that are answered only once the recording is transcribed. By default a
 * request fails after 5 minutes without an answer. The service would still charge for it,
 * and trying again would pay for the same audio twice.
 */
export const patient = new Agent({ headersTimeout: LONGEST_ANSWER_MS })

/**
 * Sends a request, and turns every way it can fail into a {@link TranscriptionError}.
 * A form in it has to be a FormData from undici too, not the one that is built into Node.
 */
export async function request(url: string, options: RequestInit): Promise<Response> {
  let response: Response
  try {
    response = await fetch(url, options)
  } catch (error) {
    // If the service got the recording and then took too long, it may charge for it. Trying
    // again would pay twice, so that is left to the owner.
    const isTooLate = error instanceof Error && error.cause instanceof errors.HeadersTimeoutError
    const isTemporary = !(isTooLate && options.method === 'POST')
    throw new TranscriptionError('service', `no answer: ${String(error)}`, { isTemporary })
  }
  if (response.ok) return response
  const { status } = response
  // It can say something about the file or the account, so it belongs in the log and not on the page.
  const message = `status ${status}: ${(await response.text()).slice(0, 500)}`
  if (status === 402 || message.includes('quota_exceeded')) throw new TranscriptionError('quota', message)
  if ([400, 415, 422].includes(status)) throw new TranscriptionError('unsupported', message)
  throw new TranscriptionError('service', message, { isTemporary: status === 429 || status >= 500 })
}
