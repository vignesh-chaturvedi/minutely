export type RecordingStatus = 'transcribing' | 'failed' | 'ready'

/** Why a recording has no transcript. Each one needs something else from the person. */
export type RecordingProblem =
  /** The file did not arrive, or is larger than {@link MAX_RECORDING_BYTES}. */
  | 'upload'
  /** The file is not a recording that the transcription service can read. */
  | 'unsupported'
  | 'no-speech'
  /** The transcription service has no minutes left. */
  | 'quota'
  /** The transcription service does not answer, or gave up. Trying again can help. */
  | 'service'

export const MAX_RECORDING_BYTES = 500 * 1024 * 1024
export const MAX_TITLE_LENGTH = 100

export interface TranscriptSummary {
  id: string
  title: string
  createdAt: string
  /** Null if it was not made from a recording. */
  recording: { status: RecordingStatus; durationMs: number | null } | null
}

/** What a page needs to know about the recording of its transcript. */
export interface RecordingInfo {
  title: string
  status: RecordingStatus
  problem: RecordingProblem | null
  /** How long the transcription has been running. */
  elapsedMs: number
  /** A link to the audio that works for a few hours. Null until the transcript is ready. */
  audioUrl: string | null
}

export interface RecordingResponse {
  /** Null if the transcript was not made from a recording. */
  recording: RecordingInfo | null
}

export interface UploadResponse {
  upload: string
  /** Where to send the file, with PUT. */
  url: string
}
