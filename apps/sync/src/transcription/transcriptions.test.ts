import type { RecordingResponse, TranscriptSummary } from '@minutely/protocol'
import type { Timings } from '@minutely/transcript/timing'
import type { SpokenWord } from '@minutely/transcript/recording'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { createSyncServer, type SyncServer, type SyncServerOptions } from '../server.ts'
import { MemoryFiles } from '../storage/memory-files.ts'
import { MemoryStore } from '../storage/memory-store.ts'
import { namesAsTokens, testOptions, until } from '../testing.ts'
import { TranscriptionError, type Callback, type Transcriber } from './transcriber.ts'

const WORDS: SpokenWord[] = [
  { text: '始め', startMs: 0, endMs: 400, speaker: 'a' },
  { text: 'ます。', startMs: 400, endMs: 900, speaker: 'a' },
  { text: 'はい。', startMs: 1_000, endMs: 1_500, speaker: 'b' },
]

/** A service whose answers the test decides. */
class FakeService implements Transcriber {
  readonly name = 'fake'
  callsBack = false
  starts = 0
  collects = 0
  answer: () => Promise<{ jobId: string } | { result: unknown }> = async () => ({ result: WORDS })
  result: unknown = null

  start(): ReturnType<Transcriber['start']> {
    this.starts += 1
    return this.answer()
  }

  async collect(): Promise<unknown> {
    this.collects += 1
    return this.result
  }

  words(result: unknown): SpokenWord[] {
    return result as SpokenWord[]
  }

  receive(body: string, signature: string | undefined): Callback | null {
    return signature === 'signed' ? (JSON.parse(body) as Callback) : null
  }
}

let store: MemoryStore
let files: MemoryFiles
let service: FakeService
const servers: SyncServer[] = []

beforeEach(() => {
  store = new MemoryStore()
  files = new MemoryFiles()
  service = new FakeService()
  for (const kind of ['error', 'warn'] as const) vi.spyOn(console, kind).mockImplementation(() => {})
})
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await Promise.all(servers.splice(0).map((server) => server.close()))
})

/** Starts a server and returns a function that sends requests to it. */
async function startServer(options: Partial<SyncServerOptions> = {}) {
  const server = createSyncServer({
    ...testOptions(),
    store,
    identity: namesAsTokens,
    saving: { delayMs: 1 },
    recordings: { files, transcriber: service, retryDelaysMs: [1, 1], pollMs: 1 },
    ...options,
  })
  servers.push(server)
  const port = await server.listen(0)
  return async <T>(who: string, request: string, body?: object, headers: Record<string, string> = {}) => {
    const [method, path] = request.split(' ') as [string, string]
    const response = await fetch(`http://localhost:${port}${path}`, {
      method,
      headers: { authorization: `Bearer ${who}`, ...headers },
      body: body && JSON.stringify(body),
    })
    return { status: response.status, body: (await response.json()) as T }
  }
}

type Send = Awaited<ReturnType<typeof startServer>>

/** Uploads a file and creates a transcript from it. */
async function addRecording(send: Send, content = 'audio', who = 'alice'): Promise<string> {
  const { body } = await send<{ upload: string; url: string }>(who, 'POST /uploads', { contentType: 'audio/mpeg', bytes: content.length })
  expect(body.url).toBe(`memory:audio/${who}/${body.upload}`)
  await files.write(`audio/${who}/${body.upload}`, Buffer.from(content), 'audio/mpeg')
  const created = await send<{ id: string }>(who, 'POST /recordings', { upload: body.upload, title: ' 定例会議 ' })
  expect(created.status).toBe(200)
  return created.body.id
}

const recordingOf = async (send: Send, id: string, who = 'alice') =>
  (await send<RecordingResponse>(who, `GET /transcripts/${id}/recording`)).body.recording

async function finished(id: string) {
  let status: string | undefined
  await until('the recording is finished', () => {
    void store.details(id).then((details) => (status = details?.recording?.status))
    return status !== undefined && status !== 'transcribing'
  })
  return (await store.details(id))!.recording!
}

async function textOf(id: string): Promise<string> {
  const doc = new Y.Doc()
  for (const update of (await store.open(id))!.updates) Y.applyUpdate(doc, update)
  return doc.getXmlFragment('transcript').toArray().map((block) => (block as Y.XmlElement).toArray().join('')).join('|')
}

test('a recording becomes a transcript with the time of every word', async () => {
  const send = await startServer()
  const id = await addRecording(send)
  expect(await finished(id)).toMatchObject({ status: 'ready', durationMs: 1_500, problem: null })
  expect(await textOf(id)).toBe('始めます。|はい。')

  expect(await recordingOf(send, id, 'bob')).toMatchObject({
    title: '定例会議',
    status: 'ready',
    audioUrl: expect.stringMatching(/^memory:audio\/alice\//) as string,
  })
  const { body } = await send<Timings>('bob', `GET /transcripts/${id}/timings`)
  expect(body.segments).toEqual([
    { id: 's1', words: [['始め', 0, 400], ['ます。', 400, 900]] },
    { id: 's2', words: [['はい。', 1_000, 1_500]] },
  ])
  const list = await send<{ transcripts: TranscriptSummary[] }>('alice', 'GET /transcripts')
  expect(list.body.transcripts).toMatchObject([{ id, title: '定例会議', recording: { status: 'ready', durationMs: 1_500 } }])
})

test('the same audio is only transcribed once', async () => {
  const send = await startServer()
  const [first, again, other] = [await addRecording(send), await addRecording(send, 'audio', 'bob'), await addRecording(send, 'other')]
  // The first two can run at the same time, so this one comes after them.
  await Promise.all([first, again, other].map(finished))
  const starts = service.starts
  const last = await addRecording(send)
  expect(await finished(last)).toMatchObject({ status: 'ready' })
  expect(service.starts).toBe(starts)
  expect(await textOf(last)).toBe('始めます。|はい。')
})

test('tries again when the service does not answer for a moment', async () => {
  const send = await startServer()
  service.answer = async () => {
    if (service.starts < 3) throw new TranscriptionError('service', 'busy', { isTemporary: true })
    return { result: WORDS }
  }
  expect(await finished(await addRecording(send))).toMatchObject({ status: 'ready' })
  expect(service.starts).toBe(3)
})

test('a failure says why, and only the owner can try again', async () => {
  const send = await startServer()
  service.answer = async () => {
    throw new TranscriptionError('quota', 'no minutes left')
  }
  const id = await addRecording(send)
  await finished(id)
  expect(service.starts).toBe(1)
  expect(await recordingOf(send, id)).toMatchObject({ status: 'failed', problem: 'quota', audioUrl: null })

  service.answer = async () => ({ result: WORDS })
  expect((await send('bob', `POST /transcripts/${id}/retry`)).status).toBe(403)
  expect((await send('alice', `POST /transcripts/${id}/retry`)).status).toBe(200)
  expect(await finished(id)).toMatchObject({ status: 'ready', problem: null })
  expect((await send('alice', `POST /transcripts/${id}/retry`)).status).toBe(409)
})

test('a recording without speech fails', async () => {
  service.answer = async () => ({ result: [] })
  expect(await finished(await addRecording(await startServer()))).toMatchObject({ status: 'failed', problem: 'no-speech' })
})

test('asks for the result of a job until it is there', async () => {
  const send = await startServer()
  service.answer = async () => ({ jobId: 'job-1' })
  const id = await addRecording(send)
  await until('it has asked a few times', () => service.collects > 3)
  service.result = WORDS
  expect(await finished(id)).toMatchObject({ status: 'ready', jobId: 'job-1' })
  expect(service.starts).toBe(1)
})

test('another server finishes the job after a restart', async () => {
  const send = await startServer()
  service.answer = async () => ({ jobId: 'job-1' })
  const id = await addRecording(send)
  await until('the job runs', () => service.collects > 0)
  await servers.pop()!.close()
  expect((await store.details(id))!.recording).toMatchObject({ status: 'transcribing', jobId: 'job-1' })

  service.result = WORDS
  await recordingOf(await startServer(), id)
  expect(await finished(id)).toMatchObject({ status: 'ready' })
  expect(service.starts).toBe(1)
})

test('a job that takes too long fails, and trying again starts a new one', async () => {
  const send = await startServer({ recordings: { files, transcriber: service, retryDelaysMs: [], pollMs: 1, timeoutMs: 20 } })
  service.answer = async () => ({ jobId: `job-${service.starts}` })
  const id = await addRecording(send)
  expect(await finished(id)).toMatchObject({ status: 'failed', problem: 'service', jobId: null })
  service.result = WORDS
  await send('alice', `POST /transcripts/${id}/retry`)
  expect(await finished(id)).toMatchObject({ status: 'ready', jobId: 'job-2' })
})

test('a job whose service was unreachable is asked for again, and not started again', async () => {
  const send = await startServer()
  service.answer = async () => ({ jobId: 'job-1' })
  const collect = vi.spyOn(service, 'collect').mockRejectedValue(new TranscriptionError('service', 'down', { isTemporary: true }))
  const id = await addRecording(send)
  expect(await finished(id)).toMatchObject({ status: 'failed', jobId: 'job-1' })
  collect.mockResolvedValue(WORDS)
  await send('alice', `POST /transcripts/${id}/retry`)
  expect(await finished(id)).toMatchObject({ status: 'ready' })
  expect(service.starts).toBe(1)
})

test('a service that calls back delivers the result itself', async () => {
  const send = await startServer()
  service.callsBack = true
  service.answer = async () => ({ jobId: 'job-1' })
  const id = await addRecording(send)
  const path = 'POST /callbacks/transcription'
  const callback = { transcriptId: id, result: WORDS }
  expect((await send('', path, callback, { 'elevenlabs-signature': 'wrong' })).status).toBe(401)
  expect((await store.details(id))!.recording!.status).toBe('transcribing')

  expect((await send('', path, callback, { 'elevenlabs-signature': 'signed' })).status).toBe(200)
  expect(await finished(id)).toMatchObject({ status: 'ready' })
  // It can arrive twice, or for a transcript that is gone.
  expect((await send('', path, callback, { 'elevenlabs-signature': 'signed' })).status).toBe(200)
  expect((await send('', path, { ...callback, transcriptId: 'gone' }, { 'elevenlabs-signature': 'signed' })).status).toBe(200)
  expect(await textOf(id)).toBe('始めます。|はい。')
  expect(service.collects).toBe(0)
})

test('a result that got lost on the way is asked for after a minute', async () => {
  const send = await startServer()
  service.callsBack = true
  service.result = WORDS
  service.answer = async () => ({ jobId: 'job-1' })
  const id = await addRecording(send)
  await until('the job has started', () => service.starts === 1)
  await recordingOf(send, id)
  expect(service.collects).toBe(0)

  await store.updateRecording(id, 'transcribing', { startedAt: Date.now() - 61_000 })
  await recordingOf(send, id)
  expect(await finished(id)).toMatchObject({ status: 'ready' })
  expect(service.collects).toBe(1)
})

test('a recording that was being sent when the server stopped can be tried again', async () => {
  const send = await startServer()
  let fail: (error: Error) => void = () => {}
  service.answer = () => new Promise((_, reject) => (fail = reject))
  const id = await addRecording(send)
  await until('the file is being sent', () => service.starts === 1)
  const closing = servers.pop()!.close()
  // This is what the signal does to a real request.
  setTimeout(() => fail(new TranscriptionError('service', 'aborted', { isTemporary: true })), 5)
  await closing
  expect((await store.details(id))!.recording).toMatchObject({ status: 'failed', problem: 'service' })
  expect(service.starts).toBe(1)
})

test('refuses what it cannot use', async () => {
  const send = await startServer()
  const statusOf = async (who: string, request: string, body?: object) => (await send(who, request, body)).status
  const audio = { contentType: 'audio/mpeg', bytes: 5 }
  expect(await statusOf('', 'POST /uploads', audio)).toBe(401)
  expect(await statusOf('alice', 'POST /uploads', { ...audio, contentType: 'text/html' })).toBe(415)
  expect(await statusOf('alice', 'POST /uploads', { ...audio, bytes: 0 })).toBe(413)
  expect(await statusOf('alice', 'POST /uploads', { ...audio, bytes: 501 * 1024 * 1024 })).toBe(413)

  await files.write('audio/alice/file', Buffer.from('audio'), 'audio/mpeg')
  const recording = { upload: 'file', title: '会議' }
  expect(await statusOf('alice', 'POST /recordings', { ...recording, title: ' ' })).toBe(400)
  expect(await statusOf('alice', 'POST /recordings', { ...recording, title: 'あ'.repeat(101) })).toBe(400)
  expect(await statusOf('alice', 'POST /recordings', { ...recording, upload: '../bob/file' })).toBe(400)
  // The file of someone else.
  expect(await statusOf('bob', 'POST /recordings', recording)).toBe(404)
})

test('people without access see neither the recording nor the times', async () => {
  const send = await startServer()
  const id = await addRecording(send)
  await finished(id)
  await send('alice', `PATCH /transcripts/${id}`, { linkRole: 'none' })
  expect((await send('bob', `GET /transcripts/${id}/recording`)).status).toBe(403)
  expect((await send('bob', `GET /transcripts/${id}/timings`)).status).toBe(403)
  expect((await send('bob', 'GET /transcripts/nothing/recording')).status).toBe(404)
})

test('a transcript without a recording says so, and works without a transcription service', async () => {
  const send = await startServer({ recordings: undefined })
  const { body } = await send<{ id: string }>('alice', 'POST /transcripts')
  expect(await recordingOf(send, body.id)).toBeNull()
  expect((await send('alice', `GET /transcripts/${body.id}/timings`)).status).toBe(404)
  expect((await send('alice', 'POST /uploads', { contentType: 'audio/mpeg', bytes: 5 })).status).toBe(501)
})
