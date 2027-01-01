import {
  MAX_TITLE_LENGTH,
  type LinkRole,
  type RecordingInfo,
  type RecordingResponse,
  type TranscriptSummary,
  type UploadResponse,
} from '@minutely/protocol'
import type { Timings } from '@minutely/transcript/timing'
import type { Account } from './account'
import type { ClientConfig } from './config'

export class RequestError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

async function request<T>(
  { syncUrl }: ClientConfig,
  account: Account,
  method: string,
  path: string,
  body?: object,
): Promise<T> {
  const response = await fetch(syncUrl.replace(/^ws/, 'http') + path, {
    method,
    headers: { authorization: `Bearer ${await account.getToken()}`, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  })
  if (!response.ok) throw new RequestError(`${method} ${path} answered ${response.status}`, response.status)
  return (await response.json()) as T
}

export async function listTranscripts(config: ClientConfig, account: Account): Promise<TranscriptSummary[]> {
  const { transcripts } = await request<{ transcripts: TranscriptSummary[] }>(config, account, 'GET', '/transcripts')
  return transcripts
}

export async function createTranscript(config: ClientConfig, account: Account): Promise<string> {
  return (await request<{ id: string }>(config, account, 'POST', '/transcripts')).id
}

export async function setLinkRole(
  config: ClientConfig,
  account: Account,
  id: string,
  linkRole: LinkRole,
): Promise<void> {
  await request(config, account, 'PATCH', `/transcripts/${id}`, { linkRole })
}

/** Returns null if the transcript was not made from a recording. */
export async function getRecording(config: ClientConfig, account: Account, id: string): Promise<RecordingInfo | null> {
  return (await request<RecordingResponse>(config, account, 'GET', `/transcripts/${id}/recording`)).recording
}

export function getTimings(config: ClientConfig, account: Account, id: string): Promise<Timings> {
  return request(config, account, 'GET', `/transcripts/${id}/timings`)
}

export async function retryRecording(config: ClientConfig, account: Account, id: string): Promise<void> {
  await request(config, account, 'POST', `/transcripts/${id}/retry`)
}

interface UploadOptions {
  /** Called with the share that has arrived, from 0 to 1. */
  onProgress: (share: number) => void
  signal: AbortSignal
}

/** Uploads a recording, and returns the id of the transcript that it becomes. */
export async function uploadRecording(
  config: ClientConfig,
  account: Account,
  file: File,
  { onProgress, signal }: UploadOptions,
): Promise<string> {
  const details = { contentType: file.type, bytes: file.size }
  const { upload, url } = await request<UploadResponse>(config, account, 'POST', '/uploads', details)
  await send(url, file, onProgress, signal)
  const title = file.name.replace(/\.[^.]+$/, '').trim().slice(0, MAX_TITLE_LENGTH) || file.name.slice(0, MAX_TITLE_LENGTH)
  return (await request<{ id: string }>(config, account, 'POST', '/recordings', { upload, title })).id
}

/** Sends a file with XMLHttpRequest, because fetch does not tell how much has arrived. */
function send(url: string, file: File, onProgress: (share: number) => void, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const upload = new XMLHttpRequest()
    upload.upload.onprogress = ({ loaded, total }) => onProgress(loaded / total)
    upload.onload = () =>
      upload.status < 300 ? resolve() : reject(new RequestError(`the upload answered ${upload.status}`, upload.status))
    upload.onerror = () => reject(new Error('the upload was interrupted'))
    upload.onabort = () => reject(signal.reason as Error)
    signal.addEventListener('abort', () => upload.abort(), { once: true })
    upload.open('PUT', url)
    upload.setRequestHeader('content-type', file.type)
    upload.send(file)
  })
}
