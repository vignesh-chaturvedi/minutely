/**
 * Version of the shared document's structure. The browser and the sync server
 * must agree on it, because an editor with an older schema can delete content
 * it does not recognise.
 */
export const SCHEMA_VERSION = 1

export interface HealthResponse {
  status: 'ok'
  schemaVersion: number
}

/** Room ids appear in web addresses, so they stay short and plain. */
export function isRoomId(value: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(value)
}

/**
 * Reasons the server closes a connection. Following the y-websocket convention,
 * 4400 to 4499 means that trying again cannot help, and 4500 to 4599 means try later.
 */
export const CloseCode = {
  /** Set by the WebSocket layer when a message is over the size limit. */
  MessageTooBig: 1009,
  ServerRestart: 1012,
  InvalidMessage: 4400,
  /** The sign-in is missing, expired or not valid. */
  NotSignedIn: 4401,
  NoAccess: 4403,
  NotFound: 4404,
  OutdatedClient: 4426,
  /** Too many open transcripts, or the database does not answer. */
  ServerBusy: 4503,
} as const

/** Whether a client should stop reconnecting after this close code. */
export function isFinalClose(code: number): boolean {
  return code === CloseCode.MessageTooBig || (code >= 4400 && code < 4500)
}

export { isLinkRole, isRole, LINK_ROLES, type Access, type LinkRole, type Role } from './access.ts'
export { decodeMessage, encodeMessage, type Message } from './messages.ts'
export {
  MAX_RECORDING_BYTES,
  MAX_TITLE_LENGTH,
  type RecordingInfo,
  type RecordingProblem,
  type RecordingResponse,
  type RecordingStatus,
  type TranscriptSummary,
  type UploadResponse,
} from './recordings.ts'
