import { createHmac, timingSafeEqual } from 'node:crypto'
import type { SpokenWord } from '@minutely/transcript/recording'
import { FormData } from 'undici'
import { patient, request, TranscriptionError, type Audio, type Callback, type Transcriber } from './transcriber.ts'

export interface ElevenLabsOptions {
  apiKey: string
  /**
   * The secret of a webhook in the ElevenLabs account. With it, ElevenLabs fetches the
   * audio itself and calls back with the result. Neither can reach a local computer, so
   * without it the file is sent along, and the answer is the result.
   */
  webhookSecret?: string
  baseUrl?: string
}

interface Result {
  words: { text: string; start: number; end: number; type: string; speaker_id?: string | null }[]
}

interface WebhookEvent {
  type: string
  error_message?: string
  webhook_metadata?: Metadata | string
  data?: { webhook_metadata?: Metadata | string; transcription?: Result }
}

interface Metadata {
  transcriptId?: string
}

const MODEL = 'scribe_v3'
/** A signature older than this could be a copy that someone sends again. */
const MAX_SIGNATURE_AGE_MS = 30 * 60_000

/** ElevenLabs Scribe. */
export class ElevenLabs implements Transcriber {
  readonly name = `elevenlabs-${MODEL}`
  readonly callsBack: boolean
  readonly #apiKey: string
  readonly #webhookSecret: string | undefined
  readonly #url: string

  constructor({ apiKey, webhookSecret, baseUrl = 'https://api.elevenlabs.io' }: ElevenLabsOptions) {
    this.#apiKey = apiKey
    this.#webhookSecret = webhookSecret
    this.#url = `${baseUrl}/v1/speech-to-text`
    this.callsBack = webhookSecret !== undefined
  }

  async start(audio: Audio, signal: AbortSignal): Promise<{ jobId: string } | { result: unknown }> {
    const form = new FormData()
    form.set('model_id', MODEL)
    form.set('diarize', 'true')
    form.set('timestamps_granularity', 'word')
    form.set('tag_audio_events', 'false')
    if (this.callsBack) {
      form.set('source_url', await audio.link())
      form.set('webhook', 'true')
      form.set('webhook_metadata', JSON.stringify({ transcriptId: audio.transcriptId } satisfies Metadata))
    } else {
      form.set('file', new Blob([new Uint8Array(await audio.read())], { type: audio.contentType }), 'recording')
    }
    const response = await request(this.#url, {
      method: 'POST',
      headers: this.#headers,
      body: form,
      // Starting a job is quick, and stopping halfway would leave us without its id.
      ...(!this.callsBack && { signal, dispatcher: patient }),
    })
    const answer = (await response.json()) as { transcription_id?: string | null }
    if (!this.callsBack) return { result: answer }
    if (!answer.transcription_id) throw new TranscriptionError('service', 'the answer has no transcription_id')
    return { jobId: answer.transcription_id }
  }

  async collect(jobId: string): Promise<unknown> {
    try {
      const url = `${this.#url}/transcripts/${encodeURIComponent(jobId)}`
      return await (await request(url, { headers: this.#headers })).json()
    } catch (error) {
      if (error instanceof TranscriptionError && error.message.startsWith('status 404')) return null
      throw error
    }
  }

  words(result: unknown): SpokenWord[] {
    const words: SpokenWord[] = []
    for (const { text, start, end, type, speaker_id } of (result as Result).words) {
      const last = words.at(-1)
      if (type === 'word') {
        words.push({
          text,
          startMs: Math.round(start * 1000),
          endMs: Math.round(end * 1000),
          speaker: speaker_id ?? null,
        })
      } else if (type === 'spacing' && last) {
        last.text += text
      }
    }
    return words
  }

  receive(body: string, signature: string | undefined): Callback | null {
    if (!this.#webhookSecret || !isSigned(body, signature, this.#webhookSecret)) return null
    const event = JSON.parse(body) as WebhookEvent
    const metadata = event.data?.webhook_metadata ?? event.webhook_metadata
    const { transcriptId } = (typeof metadata === 'string' ? JSON.parse(metadata) : (metadata ?? {})) as Metadata
    // Other projects can share the account, and with it the webhook.
    if (!transcriptId) return null
    if (event.data?.transcription) return { transcriptId, result: event.data.transcription }
    console.error(`transcribing ${transcriptId} failed:`, event.error_message)
    return { transcriptId, problem: 'service' }
  }

  get #headers() {
    return { 'xi-api-key': this.#apiKey }
  }
}

/** Checks a header like "t=1700000000,v0=5f2c...", where v0 signs the time and the body. */
function isSigned(body: string, header: string | undefined, secret: string): boolean {
  const parts = new Map(header?.split(',').map((part) => part.split('=', 2) as [string, string]))
  const time = parts.get('t')
  if (!time || !(Math.abs(Date.now() - Number(time) * 1000) <= MAX_SIGNATURE_AGE_MS)) return false
  const expected = createHmac('sha256', secret).update(`${time}.${body}`).digest()
  const received = Buffer.from(parts.get('v0') ?? '', 'hex')
  return received.length === expected.length && timingSafeEqual(received, expected)
}
