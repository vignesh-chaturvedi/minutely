import { setTimeout as sleep } from 'node:timers/promises'
import { encodeTranscript } from '@minutely/transcript/document'
import { importRecording } from '@minutely/transcript/recording'
import { readJson, writeJson, type Files } from '../storage/files.ts'
import type { Recording, TranscriptStore } from '../storage/store.ts'
import { TranscriptionError, type Callback, type Transcriber } from './transcriber.ts'

export interface TranscriptionsOptions {
  store: TranscriptStore
  files: Files
  transcriber: Transcriber
  /** Adds the finished text to a transcript, for everyone who has it open too. */
  publish(id: string, document: Uint8Array): Promise<unknown>
  /** How long to wait before each new try, when the service does not answer. */
  retryDelaysMs?: number[]
  /** How often to ask for the result of a job. */
  pollMs?: number
  /** A job that takes longer than this has failed. */
  timeoutMs?: number
}

/** The service reads the file once, soon after the job has started. */
const AUDIO_LINK_LIFETIME_MS = 60 * 60_000

/**
 * Turns recordings into transcripts.
 *
 * Every step can run twice without harm, and the result is saved before anything else
 * happens to it. So when a server stops halfway, the next one that is asked about the
 * recording finishes the work, and audio with a saved result is never paid for again.
 */
export class Transcriptions {
  readonly #options: TranscriptionsOptions
  readonly #running = new Map<string, Promise<void>>()
  readonly #lastChecks = new Map<string, number>()
  readonly #closed = new AbortController()

  constructor(options: TranscriptionsOptions) {
    this.#options = options
  }

  /** Starts to transcribe a recording that is marked as being transcribed. */
  start(id: string): Promise<void> {
    let work = this.#running.get(id)
    if (!work) {
      work = this.#run(id).finally(() => this.#running.delete(id))
      this.#running.set(id, work)
    }
    return work
  }

  /** Carries on with work that another server left behind, if it looks like it did. */
  async resume(id: string, { startedAt, jobId }: Recording): Promise<void> {
    if (this.#running.has(id)) return
    if (!jobId) {
      // Another server can still be busy with it, and starting again could cost money twice.
      if (this.#isLate(startedAt)) await this.#fail(id, { problem: 'service' })
      return
    }
    // The result normally comes to us. This is for the case that it got lost on the way.
    const wait = this.#options.transcriber.callsBack ? 60_000 : this.#pollMs
    if (Date.now() - Math.max(startedAt, this.#lastChecks.get(id) ?? 0) < wait) return
    this.#lastChecks.set(id, Date.now())
    void this.start(id)
  }

  /** Takes in what the service sent to us. */
  async deliver(callback: Callback): Promise<void> {
    const { store, files, transcriber } = this.#options
    const { transcriptId: id } = callback
    const recording = (await store.details(id))?.recording
    if (recording?.status !== 'transcribing') return
    if ('problem' in callback) return this.#fail(id, { problem: callback.problem, jobId: null })
    const audio = await files.info(recording.audioPath)
    if (audio) await writeJson(files, resultPath(transcriber, audio.hash), callback.result)
    // The result is safe now, so the service does not have to wait for the rest. It can
    // be so quick that the job is not completely started yet.
    void Promise.resolve(this.#running.get(id)).then(() => this.start(id))
  }

  /**
   * Stops waiting. A job that the service works on goes on when someone asks the next
   * server about it. A recording that we are sending right now counts as failed.
   */
  async close(): Promise<void> {
    this.#closed.abort()
    await Promise.all(this.#running.values())
  }

  async #run(id: string): Promise<void> {
    const { store } = this.#options
    try {
      const details = await store.details(id)
      if (details?.recording?.status === 'transcribing') await this.#transcribe(id, details.title, details.recording)
    } catch (error) {
      console.error(`transcribing ${id} failed:`, error)
      const known = error instanceof TranscriptionError ? error : null
      // While the service only does not answer, the job can still have a result.
      const job = known?.isTemporary ? {} : { jobId: null }
      await this.#fail(id, { problem: known?.problem ?? 'service', ...job }).catch((reason: unknown) =>
        console.error(`could not save that ${id} failed:`, reason),
      )
    }
  }

  async #transcribe(id: string, title: string, recording: Recording): Promise<void> {
    const { store, files, transcriber, publish } = this.#options
    const audio = await files.info(recording.audioPath)
    if (!audio) throw new TranscriptionError('upload', `${recording.audioPath} does not exist`)

    const savedResult = resultPath(transcriber, audio.hash)
    let result = await readJson(files, savedResult)
    if (!result) {
      result = await this.#ask(id, recording, audio.contentType)
      if (!result) return
      await writeJson(files, savedResult, result)
    }

    const words = transcriber.words(result)
    if (words.length === 0) throw new TranscriptionError('no-speech', 'nobody says anything')
    const { transcript, timings } = importRecording(title, words)
    const timingPath = `timings/${id}.json.gz`
    await writeJson(files, timingPath, timings)
    await publish(id, encodeTranscript(transcript))
    const durationMs = words.at(-1)!.endMs
    await store.updateRecording(id, 'transcribing', { status: 'ready', timingPath, durationMs })
  }

  /** Returns the result, or null if it comes later. */
  async #ask(id: string, recording: Recording, contentType: string): Promise<unknown> {
    const { store, files, transcriber } = this.#options
    const { audioPath, startedAt } = recording
    let { jobId } = recording
    if (jobId === null) {
      const audio = {
        transcriptId: id,
        contentType,
        link: () => files.link(audioPath, AUDIO_LINK_LIFETIME_MS),
        read: () => files.read(audioPath),
      }
      const started = await this.#withRetries(() => transcriber.start(audio, this.#closed.signal))
      if ('result' in started) return started.result
      jobId = started.jobId
      await store.updateRecording(id, 'transcribing', { jobId })
      if (transcriber.callsBack) return null
    }

    for (;;) {
      const result = await this.#withRetries(() => transcriber.collect(jobId))
      if (result) return result
      if (this.#isLate(startedAt)) throw new TranscriptionError('service', `job ${jobId} takes too long`)
      if (transcriber.callsBack) return null
      await this.#sleep(this.#pollMs)
      if (this.#closed.signal.aborted) return null
    }
  }

  async #fail(id: string, changes: Pick<Recording, 'problem'> & Partial<Recording>): Promise<void> {
    await this.#options.store.updateRecording(id, 'transcribing', { status: 'failed', ...changes })
  }

  get #pollMs(): number {
    return this.#options.pollMs ?? 10_000
  }

  #isLate(startedAt: number): boolean {
    return Date.now() - startedAt > (this.#options.timeoutMs ?? 60 * 60_000)
  }

  /** Ends early when the server stops. */
  async #sleep(ms: number): Promise<void> {
    await sleep(ms, null, { signal: this.#closed.signal }).catch(() => {})
  }

  async #withRetries<T>(task: () => Promise<T>): Promise<T> {
    for (const delayMs of this.#options.retryDelaysMs ?? [2_000, 10_000, 30_000]) {
      try {
        return await task()
      } catch (error) {
        if (!(error instanceof TranscriptionError && error.isTemporary) || this.#closed.signal.aborted) throw error
        console.warn(`will try again in ${delayMs} ms:`, error.message)
        await this.#sleep(delayMs)
      }
    }
    return task()
  }
}

/** Depends only on the audio, so that the same file is never transcribed twice. */
function resultPath({ name }: Transcriber, hash: string): string {
  return `transcriptions/${name}/${hash}.json.gz`
}
