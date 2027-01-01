import type { LinkRole, RecordingProblem, RecordingStatus, TranscriptSummary } from '@minutely/protocol'

/** Who owns a transcript, and what its link allows. */
export interface Sharing {
  ownerUid: string
  linkRole: LinkRole
}

/** The recording that a transcript was made from. */
export interface Recording {
  status: RecordingStatus
  /** Where the audio and the times of its words are in {@link Files}. */
  audioPath: string
  timingPath: string | null
  durationMs: number | null
  /** When the transcription started, in milliseconds since 1970. */
  startedAt: number
  /** What the transcription service calls this job, so that any server can ask for its result. */
  jobId: string | null
  /** Why it failed. */
  problem: RecordingProblem | null
}

export interface NewTranscript extends Sharing {
  title: string
  /** The document as one Yjs update. */
  document: Uint8Array
  recording?: Recording
}

export interface TranscriptDetails {
  title: string
  sharing: Sharing
  recording: Recording | null
}

/** Where transcripts are kept. */
export interface TranscriptStore {
  /** Saves a new transcript and returns its id. */
  create(transcript: NewTranscript): Promise<string>
  /** The newest transcripts of one person. */
  listOwned(uid: string): Promise<TranscriptSummary[]>
  /** Changes what the link allows. Only the owner may. */
  setLinkRole(id: string, uid: string, linkRole: LinkRole): Promise<'done' | 'not-owner' | 'not-found'>
  /** Reads everything but the text. Returns null if there is no transcript with this id. */
  details(id: string): Promise<TranscriptDetails | null>
  /**
   * Changes the recording of a transcript, if its status is still the expected one.
   * Returns whether it did, so that two servers never both act on the same change.
   */
  updateRecording(id: string, expected: RecordingStatus, changes: Partial<Recording>): Promise<boolean>
  /** Reads a transcript, or returns null if there is none with this id. */
  open(id: string): Promise<OpenedTranscript | null>
}

export interface OpenedTranscript {
  sharing: Sharing
  /** Yjs updates that together make up the document. Their order does not matter. */
  updates: Uint8Array[]
  log: DocumentLog
}

/**
 * The saved form of one open document: a snapshot, and a log of the changes since.
 *
 * Yjs updates can be applied in any order and more than once. The log is therefore
 * treated as a set of changes, and what matters is only that none goes missing. Two
 * servers can write to the same log for a while, as happens during a release.
 *
 * Calls must not overlap.
 */
export interface DocumentLog {
  /** How many changes there are since the snapshot, and their size. */
  readonly entries: number
  readonly bytes: number
  /**
   * Saves one change of at most {@link MAX_BLOB_BYTES}. Returns the changes that
   * another server saved in the meantime, for the caller to apply.
   */
  append(update: Uint8Array): Promise<Uint8Array[]>
  /**
   * Replaces the snapshot and the log with this document, which must contain
   * everything that this log has returned or saved so far.
   *
   * Returns null when that is done. If another server replaced the snapshot first,
   * nothing is saved. It then returns everything that is stored, for the caller to
   * apply before trying again.
   */
  compact(document: Uint8Array): Promise<Uint8Array[] | null>
}

/** Firestore allows 1 MiB per document, including its name and other fields. */
export const MAX_BLOB_BYTES = 900 * 1024

export function splitBytes(bytes: Uint8Array, size: number): Uint8Array[] {
  const parts: Uint8Array[] = []
  for (let start = 0; start < bytes.length; start += size) parts.push(bytes.subarray(start, start + size))
  return parts
}
