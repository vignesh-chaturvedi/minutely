import type { SpokenWord } from '@minutely/transcript/recording'
import { FormData } from 'undici'
import { request, TranscriptionError, type Audio, type Transcriber } from './transcriber.ts'

interface Job {
  status: 'queued' | 'started' | 'processing' | 'completed' | 'error'
  error_message?: string
  segments?: { results: { tokens?: Token[] }[] }[]
}

interface Token {
  written: string
  starttime: number
  endtime: number
  label?: string
}

const ENGINE = '-a2-ja-general'
const OPTIONS = {
  grammarFileNames: ENGINE,
  // Keeps the recording out of their training data.
  loggingOptOut: 'True',
  speakerDiarization: 'True',
}

/** AmiVoice, a Japanese service. It reads WAV, MP3, FLAC and Ogg files of up to three hours. */
export class AmiVoice implements Transcriber {
  readonly name = `amivoice${ENGINE}`
  readonly callsBack = false
  readonly #apiKey: string
  readonly #url: string

  constructor({ apiKey, baseUrl = 'https://acp-api-async.amivoice.com' }: { apiKey: string; baseUrl?: string }) {
    this.#apiKey = apiKey
    this.#url = `${baseUrl}/v2/recognitions`
  }

  async start(audio: Audio, signal: AbortSignal): Promise<{ jobId: string }> {
    const form = new FormData()
    form.set('d', Object.entries(OPTIONS).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join(' '))
    // The audio has to be the last part of the request.
    form.set('a', new Blob([new Uint8Array(await audio.read())], { type: audio.contentType }), 'recording')
    const response = await request(this.#url, { method: 'POST', headers: this.#headers, body: form, signal })
    const answer = (await response.json()) as { sessionid?: string; code?: string; message?: string }
    // A request that it turns down also has the status 200.
    if (!answer.sessionid) throw new TranscriptionError('service', `${answer.code}: ${answer.message}`)
    return { jobId: answer.sessionid }
  }

  async collect(jobId: string): Promise<unknown> {
    const response = await request(`${this.#url}/${encodeURIComponent(jobId)}`, { headers: this.#headers })
    const job = (await response.json()) as Job
    if (job.status === 'error') throw new TranscriptionError('service', job.error_message ?? 'the job failed')
    return job.status === 'completed' ? job : null
  }

  words(result: unknown): SpokenWord[] {
    const tokens = ((result as Job).segments ?? []).flatMap(({ results }) => results.flatMap((each) => each.tokens ?? []))
    return tokens.map(({ written, starttime, endtime, label }) => ({
      text: written,
      startMs: starttime,
      endMs: endtime,
      speaker: label ?? null,
    }))
  }

  get #headers() {
    return { authorization: `Bearer ${this.#apiKey}` }
  }
}
