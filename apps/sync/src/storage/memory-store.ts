import { randomUUID } from 'node:crypto'
import type { LinkRole, RecordingStatus, TranscriptSummary } from '@minutely/protocol'
import type {
  DocumentLog,
  NewTranscript,
  OpenedTranscript,
  Recording,
  TranscriptDetails,
  TranscriptStore,
} from './store.ts'

interface Saved extends NewTranscript {
  createdAt: string
  updates: Uint8Array[]
}

/** Keeps transcripts in memory, for tests that are not about the database. */
export class MemoryStore implements TranscriptStore {
  readonly #transcripts = new Map<string, Saved>()
  /** Saves fail while this is set. */
  isDown = false
  readonly writes = { appends: 0, compactions: 0 }

  async create(transcript: NewTranscript): Promise<string> {
    const id = randomUUID()
    this.put(id, transcript)
    return id
  }

  put(id: string, transcript: NewTranscript): void {
    this.#transcripts.set(id, {
      ...transcript,
      createdAt: new Date().toISOString(),
      updates: [transcript.document],
    })
  }

  async listOwned(uid: string): Promise<TranscriptSummary[]> {
    return [...this.#transcripts]
      .filter(([, { ownerUid }]) => ownerUid === uid)
      .map(([id, { title, createdAt, recording }]) => ({
        id,
        title,
        createdAt,
        recording: recording ? { status: recording.status, durationMs: recording.durationMs } : null,
      }))
      .reverse()
  }

  async setLinkRole(id: string, uid: string, linkRole: LinkRole): Promise<'done' | 'not-owner' | 'not-found'> {
    const saved = this.#transcripts.get(id)
    if (!saved) return 'not-found'
    if (saved.ownerUid !== uid) return 'not-owner'
    saved.linkRole = linkRole
    return 'done'
  }

  async details(id: string): Promise<TranscriptDetails | null> {
    const saved = this.#transcripts.get(id)
    if (!saved) return null
    const { title, ownerUid, linkRole, recording } = saved
    return { title, sharing: { ownerUid, linkRole }, recording: recording ?? null }
  }

  async updateRecording(id: string, expected: RecordingStatus, changes: Partial<Recording>): Promise<boolean> {
    const saved = this.#transcripts.get(id)
    if (saved?.recording?.status !== expected) return false
    saved.recording = { ...saved.recording, ...changes }
    return true
  }

  async open(id: string): Promise<OpenedTranscript | null> {
    const saved = this.#transcripts.get(id)
    if (!saved) return null
    const { ownerUid, linkRole, updates } = saved
    return { sharing: { ownerUid, linkRole }, updates: [...updates], log: this.#openLog(saved) }
  }

  #openLog(saved: Saved): DocumentLog {
    const write = (kind: keyof MemoryStore['writes']) => {
      if (this.isDown) throw new Error('the store is down')
      this.writes[kind] += 1
    }
    let entries = saved.updates.length
    let bytes = saved.updates.reduce((sum, update) => sum + update.length, 0)
    return {
      get entries() {
        return entries
      },
      get bytes() {
        return bytes
      },
      async append(update) {
        write('appends')
        saved.updates.push(update)
        entries += 1
        bytes += update.length
        return []
      },
      async compact(document) {
        write('compactions')
        saved.updates = [document]
        entries = 0
        bytes = 0
        return null
      },
    }
  }
}
