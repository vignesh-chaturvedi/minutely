import * as Y from 'yjs'
import { MAX_BLOB_BYTES, type DocumentLog } from './store.ts'

export interface SaveQueueOptions {
  /** How long to collect edits before saving them together. */
  delayMs?: number
  /** A log longer than this, in entries or bytes, is replaced by a snapshot. */
  maxEntries?: number
  maxLogBytes?: number
}

const MAX_RETRY_DELAY_MS = 30_000
/** How often to try when the server is about to stop. */
const CLOSING_ATTEMPTS = 3

/** Saves the changes of one open document, and tells when they are safe. */
export class SaveQueue {
  readonly #doc: Y.Doc
  readonly #log: DocumentLog
  readonly #delayMs: number
  readonly #maxEntries: number
  readonly #maxLogBytes: number

  /** Changes that are only in memory so far. */
  #pending: Uint8Array[] = []
  #waiting = new Map<object, () => void>()
  #isSaving = false
  #failures = 0
  #timer: NodeJS.Timeout | undefined
  /** Saves run one after another. This is the end of the line. */
  #last: Promise<void> = Promise.resolve()

  /** The document must already contain everything that the log has. */
  constructor(
    doc: Y.Doc,
    log: DocumentLog,
    { delayMs = 2_000, maxEntries = 200, maxLogBytes = 512 * 1024 }: SaveQueueOptions = {},
  ) {
    this.#doc = doc
    this.#log = log
    this.#delayMs = delayMs
    this.#maxEntries = maxEntries
    this.#maxLogBytes = maxLogBytes
    doc.on('update', this.#onUpdate)
  }

  /**
   * Calls back once every change made up to now is saved. A newer call with the
   * same key replaces one that has not been part of a save yet.
   */
  whenSaved(key: object, callback: () => void): void {
    if (this.#isClean) callback()
    else this.#waiting.set(key, callback)
  }

  forget(key: object): void {
    this.#waiting.delete(key)
  }

  /** Saves everything now. With `compact`, also leaves a short log for the next time. */
  async close({ compact }: { compact: boolean }): Promise<void> {
    this.#doc.off('update', this.#onUpdate)
    clearTimeout(this.#timer)
    for (let attempt = 1; attempt <= CLOSING_ATTEMPTS && !(await this.#save()); attempt += 1);
    clearTimeout(this.#timer)
    if (this.#pending.length > 0) console.error('stopping with changes that could not be saved')
    else if (compact && this.#log.entries > 1) await this.#enqueue(() => this.#compact()).catch(logFailure)
  }

  get #isClean(): boolean {
    return this.#pending.length === 0 && !this.#isSaving
  }

  #onUpdate = (update: Uint8Array, origin: unknown): void => {
    // Changes that came out of the database are safe already.
    if (origin === this) return
    this.#pending.push(update)
    this.#schedule(this.#delayMs)
  }

  #schedule(delayMs: number): void {
    this.#timer ??= setTimeout(() => {
      this.#timer = undefined
      void this.#save()
    }, delayMs)
  }

  #enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#last.then(task)
    this.#last = result.then(
      () => {},
      () => {},
    )
    return result
  }

  /** Returns whether everything it tried to save is saved. */
  #save(): Promise<boolean> {
    return this.#enqueue(async () => {
      if (this.#pending.length === 0) return true
      const changes = this.#pending
      const waiting = this.#waiting
      this.#pending = []
      this.#waiting = new Map()
      this.#isSaving = true
      try {
        const update = Y.mergeUpdates(changes)
        // One log entry cannot hold a very large change, but a snapshot can.
        if (update.length > MAX_BLOB_BYTES) await this.#compact()
        else this.#apply(await this.#log.append(update))
      } catch (error) {
        logFailure(error)
        this.#isSaving = false
        this.#pending = [...changes, ...this.#pending]
        this.#waiting = new Map([...waiting, ...this.#waiting])
        this.#failures += 1
        this.#schedule(Math.min(this.#delayMs * 2 ** this.#failures, MAX_RETRY_DELAY_MS))
        return false
      }
      this.#isSaving = false
      this.#failures = 0
      for (const callback of waiting.values()) callback()
      this.#settle()

      if (this.#log.entries >= this.#maxEntries || this.#log.bytes >= this.#maxLogBytes) {
        // The changes are safe either way, so a failure here can wait for the next save.
        await this.#compact().catch(logFailure)
      }
      return true
    })
  }

  /** Answers those who asked during the save, if nothing new has come in since. */
  #settle(): void {
    if (!this.#isClean) return
    const waiting = this.#waiting
    this.#waiting = new Map()
    for (const callback of waiting.values()) callback()
  }

  async #compact(): Promise<void> {
    for (;;) {
      const others = await this.#log.compact(Y.encodeStateAsUpdate(this.#doc))
      if (others === null) return
      this.#apply(others)
    }
  }

  #apply(others: Uint8Array[]): void {
    for (const update of others) Y.applyUpdate(this.#doc, update, this)
  }
}

function logFailure(error: unknown): void {
  console.error('could not save a transcript, will try again:', error)
}
