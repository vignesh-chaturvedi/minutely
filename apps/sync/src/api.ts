import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  isLinkRole,
  isRoomId,
  MAX_RECORDING_BYTES,
  MAX_TITLE_LENGTH,
  SCHEMA_VERSION,
  type HealthResponse,
  type LinkRole,
  type RecordingResponse,
  type UploadResponse,
} from '@minutely/protocol'
import type { Identity } from './identity.ts'
import { accessFor } from './room-pool.ts'
import { readJson as readJsonFile, type Files } from './storage/files.ts'
import type { NewTranscript, TranscriptDetails, TranscriptStore } from './storage/store.ts'
import type { Transcriber } from './transcription/transcriber.ts'
import type { Transcriptions } from './transcription/transcriptions.ts'

/** What it takes to turn recordings into transcripts. */
export interface RecordingServices {
  files: Files
  transcriber: Transcriber
  transcriptions: Transcriptions
}

export interface ApiOptions {
  store: TranscriptStore
  identity: Identity
  /** Null if no transcription service is set up. Everything else works without one. */
  recordings: RecordingServices | null
  /** What a new transcript contains. */
  template: Pick<NewTranscript, 'title' | 'document'>
  onLinkRoleChange(id: string, linkRole: LinkRole): Promise<void>
}

const MAX_BODY_BYTES = 1_024
/** The result for a recording of several hours, with the time of every word. */
const MAX_CALLBACK_BYTES = 64 * 1024 * 1024
/** How long a link to the audio works. The page asks for a new one when it stops working. */
const AUDIO_LINK_LIFETIME_MS = 6 * 60 * 60_000

/** Signed-in requests carry a token and no cookies, so any website may send them. */
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-allow-methods': 'GET, POST, PATCH',
  'access-control-max-age': '86400',
}

/** The text arrives later, as a change to the shared document. An update without any changes is two bytes. */
const EMPTY_DOCUMENT = Uint8Array.of(0, 0)

const audioPath = (uid: string, upload: string) => `audio/${uid}/${upload}`

class HttpError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** Everything that happens outside of the shared text: creating, listing, sharing and recordings. */
export function createApi({ store, identity, recordings, template, onLinkRoleChange }: ApiOptions) {
  async function route(request: IncomingMessage): Promise<object> {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost')
    switch (`${request.method} ${pathname}`) {
      case 'GET /healthz':
        return { status: 'ok', schemaVersion: SCHEMA_VERSION } satisfies HealthResponse
      case 'GET /transcripts':
        return { transcripts: await store.listOwned(await personOf(request)) }
      case 'POST /transcripts':
        return { id: await store.create({ ...template, ownerUid: await personOf(request), linkRole: 'edit' }) }
      case 'POST /uploads':
        return createUpload(request)
      case 'POST /recordings':
        return createFromRecording(request)
      case 'POST /callbacks/transcription':
        return receiveResult(request)
    }

    const [, id, rest = ''] = /^\/transcripts\/([^/]+)(\/[a-z]+)?$/.exec(pathname) ?? []
    if (!id || !isRoomId(id)) throw new HttpError(404, 'not found')
    switch (`${request.method} ${rest}`) {
      case 'PATCH ':
        return changeLinkRole(request, id)
      case 'GET /recording':
        return describeRecording(id, await detailsFor(request, id))
      case 'POST /retry':
        return retry(request, id)
      case 'GET /timings':
        return readTimings(await detailsFor(request, id))
    }
    throw new HttpError(404, 'not found')
  }

  async function changeLinkRole(request: IncomingMessage, id: string): Promise<object> {
    const uid = await personOf(request)
    const { linkRole } = (await readJson(request)) as { linkRole?: unknown }
    if (!isLinkRole(linkRole)) throw new HttpError(400, 'linkRole must be edit, view or none')
    const result = await store.setLinkRole(id, uid, linkRole)
    if (result === 'not-found') throw new HttpError(404, 'not found')
    if (result === 'not-owner') throw new HttpError(403, 'only the owner can change who has access')
    await onLinkRoleChange(id, linkRole)
    return { linkRole }
  }

  /** The browser sends the file straight to the storage, so it never passes through this server. */
  async function createUpload(request: IncomingMessage): Promise<UploadResponse> {
    const { files } = recordingServices()
    const uid = await personOf(request)
    const { contentType, bytes } = (await readJson(request)) as { contentType?: unknown; bytes?: unknown }
    if (typeof contentType !== 'string' || !/^(audio|video)\/[\w.+-]+$/.test(contentType)) {
      throw new HttpError(415, 'send an audio or video file')
    }
    if (typeof bytes !== 'number' || !(bytes > 0 && bytes <= MAX_RECORDING_BYTES)) {
      throw new HttpError(413, `a recording can have up to ${MAX_RECORDING_BYTES} bytes`)
    }
    const upload = randomUUID()
    return { upload, url: await files.createUpload(audioPath(uid, upload), contentType, request.headers.origin) }
  }

  async function createFromRecording(request: IncomingMessage): Promise<{ id: string }> {
    const { files, transcriptions } = recordingServices()
    const uid = await personOf(request)
    const { upload, title } = (await readJson(request)) as { upload?: unknown; title?: unknown }
    if (typeof upload !== 'string' || !isRoomId(upload)) throw new HttpError(400, 'upload is missing')
    if (typeof title !== 'string' || title.trim() === '' || title.length > MAX_TITLE_LENGTH) {
      throw new HttpError(400, `title must have 1 to ${MAX_TITLE_LENGTH} letters`)
    }
    // The name contains the person, so nobody can use the file of someone else.
    const path = audioPath(uid, upload)
    const audio = await files.info(path)
    if (!audio) throw new HttpError(404, 'the file has not arrived')
    if (audio.bytes > MAX_RECORDING_BYTES) {
      // It was announced as a smaller one.
      await files.remove(path)
      throw new HttpError(413, `a recording can have up to ${MAX_RECORDING_BYTES} bytes`)
    }
    const id = await store.create({
      title: title.trim(),
      document: EMPTY_DOCUMENT,
      ownerUid: uid,
      linkRole: 'edit',
      recording: {
        status: 'transcribing',
        audioPath: path,
        timingPath: null,
        durationMs: null,
        startedAt: Date.now(),
        jobId: null,
        problem: null,
      },
    })
    void transcriptions.start(id)
    return { id }
  }

  async function describeRecording(id: string, { title, recording }: TranscriptDetails): Promise<RecordingResponse> {
    if (!recording) return { recording: null }
    const { status, problem, startedAt } = recording
    if (status === 'transcribing') await recordings?.transcriptions.resume(id, recording)
    const isReady = status === 'ready'
    return {
      recording: {
        title,
        status,
        problem,
        elapsedMs: Date.now() - startedAt,
        audioUrl: isReady && recordings ? await recordings.files.link(recording.audioPath, AUDIO_LINK_LIFETIME_MS) : null,
      },
    }
  }

  /** Costs money, so only the owner may. */
  async function retry(request: IncomingMessage, id: string): Promise<object> {
    const { transcriptions } = recordingServices()
    const uid = await personOf(request)
    const details = await store.details(id)
    if (!details) throw new HttpError(404, 'not found')
    if (details.sharing.ownerUid !== uid) throw new HttpError(403, 'only the owner can try again')
    const changes = { status: 'transcribing', problem: null, startedAt: Date.now() } as const
    if (!(await store.updateRecording(id, 'failed', changes))) throw new HttpError(409, 'it has not failed')
    void transcriptions.start(id)
    return {}
  }

  async function readTimings({ recording }: TranscriptDetails): Promise<object> {
    const timings = recording?.timingPath && recordings && (await readJsonFile(recordings.files, recording.timingPath))
    if (!timings) throw new HttpError(404, 'there are no word times')
    return timings
  }

  /** The transcription service sends its result here. */
  async function receiveResult(request: IncomingMessage): Promise<object> {
    const { transcriber, transcriptions } = recordingServices()
    const signature = request.headers['elevenlabs-signature']
    // Anyone can send something here, so nothing large is read without a reason.
    if (!transcriber.receive || typeof signature !== 'string') throw new HttpError(401, 'not signed')
    const callback = transcriber.receive(await readText(request, MAX_CALLBACK_BYTES), signature)
    if (!callback) throw new HttpError(401, 'not signed')
    await transcriptions.deliver(callback)
    return {}
  }

  function recordingServices(): RecordingServices {
    if (!recordings) throw new HttpError(501, 'no transcription service is set up')
    return recordings
  }

  /** Reads a transcript for someone who may see it. */
  async function detailsFor(request: IncomingMessage, id: string): Promise<TranscriptDetails> {
    const uid = await personOf(request)
    const details = await store.details(id)
    if (!details) throw new HttpError(404, 'not found')
    if (!accessFor(details.sharing, uid)) throw new HttpError(403, 'no access')
    return details
  }

  async function personOf(request: IncomingMessage): Promise<string> {
    const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1]
    const uid = token ? await identity.verify(token) : null
    if (uid === null) throw new HttpError(401, 'sign in first')
    return uid
  }

  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const reply = (status: number, body?: object) => {
      response.writeHead(status, { ...CORS, 'content-type': 'application/json' })
      response.end(body && JSON.stringify(body))
    }
    if (request.method === 'OPTIONS') return reply(204)
    try {
      reply(200, await route(request))
    } catch (error) {
      if (error instanceof HttpError) return reply(error.status, { error: error.message })
      console.error('a request failed:', error)
      reply(503, { error: 'try again later' })
    }
  }
}

async function readText(request: IncomingMessage, maxBytes: number): Promise<string> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    chunks.push(chunk)
    bytes += chunk.length
    if (bytes > maxBytes) throw new HttpError(413, 'too large')
  }
  return Buffer.concat(chunks).toString()
}

async function readJson(request: IncomingMessage): Promise<object> {
  const text = await readText(request, MAX_BODY_BYTES)
  try {
    const value: unknown = JSON.parse(text)
    if (typeof value === 'object' && value !== null) return value
  } catch {
    // Handled below, like any other wrong value.
  }
  throw new HttpError(400, 'send a JSON object')
}
