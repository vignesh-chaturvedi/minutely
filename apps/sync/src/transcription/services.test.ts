import { createHmac } from 'node:crypto'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Agent } from 'undici'
import { afterEach, expect, test, vi } from 'vitest'
import { AmiVoice } from './amivoice.ts'
import { chooseTranscriber } from './choose.ts'
import { ElevenLabs } from './elevenlabs.ts'
import { sampleWords } from './fixture.ts'
import { request, type Audio, type TranscriptionError } from './transcriber.ts'

interface Received {
  request: string
  headers: IncomingMessage['headers']
  form: FormData
}

const cleanUps: (() => void)[] = []
afterEach(() => cleanUps.splice(0).forEach((cleanUp) => cleanUp()))

/** A service that gives the same answer to everything, and remembers what it was asked. */
async function fakeService(status: number, answer: object): Promise<{ baseUrl: string; received: Received[] }> {
  const received: Received[] = []
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk)
    const type = request.headers['content-type']
    const form = type ? await new Response(Buffer.concat(chunks), { headers: { 'content-type': type } }).formData() : new FormData()
    received.push({ request: `${request.method} ${request.url}`, headers: request.headers, form })
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(answer))
  })
  await new Promise<void>((resolve) => server.listen(0, resolve))
  cleanUps.push(() => server.close())
  return { baseUrl: `http://localhost:${(server.address() as AddressInfo).port}`, received }
}

const audio: Audio = {
  transcriptId: 'meeting-1',
  contentType: 'audio/mpeg',
  link: async () => 'https://storage.example/signed',
  read: async () => Buffer.from('audio'),
}
const { signal } = new AbortController()

/** In the form that the documentation of ElevenLabs shows. */
const elevenLabsResult = {
  language_code: 'ja',
  language_probability: 0.98,
  text: '来週 です。',
  words: [
    { text: '来週', start: 0.1, end: 0.52, type: 'word', speaker_id: 'speaker_0' },
    { text: ' ', start: 0.52, end: 0.52, type: 'spacing', speaker_id: 'speaker_0' },
    { text: 'です。', start: 0.6, end: 1.2049, type: 'word', speaker_id: 'speaker_1' },
  ],
}

test('ElevenLabs gets the file and answers with the words', async () => {
  const { baseUrl, received } = await fakeService(200, elevenLabsResult)
  const service = new ElevenLabs({ apiKey: 'key', baseUrl })
  const started = await service.start(audio, signal)

  expect(received[0]).toMatchObject({ request: 'POST /v1/speech-to-text', headers: { 'xi-api-key': 'key' } })
  const { file, ...fields } = Object.fromEntries(received[0]!.form)
  expect(fields).toEqual({ model_id: 'scribe_v3', diarize: 'true', timestamps_granularity: 'word', tag_audio_events: 'false' })
  expect(await (file as File).text()).toBe('audio')
  expect(service.words('result' in started && started.result)).toEqual([
    { text: '来週 ', startMs: 100, endMs: 520, speaker: 'speaker_0' },
    { text: 'です。', startMs: 600, endMs: 1205, speaker: 'speaker_1' },
  ])
})

test('the single letters that ElevenLabs reports in Japanese become words', () => {
  const words = (speaker_id: string, letters: [text: string, start: number, end: number][]) =>
    letters.map(([text, start, end]) => ({ text, start, end, type: text === ' ' ? 'spacing' : 'word', speaker_id }))
  const read = (...words: object[][]) =>
    new ElevenLabs({ apiKey: 'key' }).words({ words: words.flat() }).map(({ text, startMs, endMs }) => [text, startMs, endMs])

  // Part of a real answer, for two computer voices.
  const real = [
    words('speaker_0', [
      ['新', 4.18, 4.56], ['し', 4.58, 4.7], ['い', 4.7, 4.82], ['ア', 4.82, 4.96], ['プ', 4.96, 5.08], ['リ', 5.08, 5.28],
      ['の', 5.28, 5.4], ['公', 5.4, 5.64], ['開', 5.64, 5.88], ['日', 5.88, 6], ['で', 6.08, 6.18], ['す', 6.2, 6.24],
      ['。', 6.24, 6.24], [' ', 6.24, 6.24],
    ]),
    words('speaker_1', [['は', 6.88, 7.02], ['い', 7.04, 7.08], ['。', 7.08, 7.08], ['開', 7.52, 7.72], ['発', 7.76, 7.98]]),
  ]
  expect(read(...real)).toEqual([
    ['新しい', 4180, 4820], ['アプリ', 4820, 5280], ['の', 5280, 5400], ['公開', 5400, 5880], ['日', 5880, 6000],
    ['です。 ', 6080, 6240], ['はい。', 6880, 7080], ['開発', 7520, 7980],
  ])

  // A word ends where the speaker stops or changes, even if the letters would go on.
  expect(read(words('a', [['開', 0, 0.2], ['発', 1.2, 1.4]]))).toHaveLength(2)
  expect(read(words('a', [['開', 0, 0.2]]), words('b', [['発', 0.2, 0.4]]))).toHaveLength(2)

  // Words that came whole are not taken apart, and not joined either.
  const english = words('a', [['It', 0, 0.1], [' ', 0.1, 0.1], ["isn't", 0.1, 0.3], [' ', 0.3, 0.3], ['$5.', 0.3, 0.6]])
  expect(read(english).map(([text]) => text)).toEqual(['It ', "isn't ", '$5.'])
})

test('with a webhook, ElevenLabs fetches the audio itself', async () => {
  const { baseUrl, received } = await fakeService(200, { message: 'ok', request_id: 'r', transcription_id: 'job-1' })
  const service = new ElevenLabs({ apiKey: 'key', webhookSecret: 'secret', baseUrl })
  expect(await service.start(audio, signal)).toEqual({ jobId: 'job-1' })
  const fields = Object.fromEntries(received[0]!.form)
  expect(fields).toMatchObject({ source_url: 'https://storage.example/signed', webhook: 'true' })
  expect(fields).not.toHaveProperty('file')
  expect(JSON.parse(fields.webhook_metadata as string)).toEqual({ transcriptId: 'meeting-1' })

  await service.collect('job-1')
  expect(received[1]!.request).toBe('GET /v1/speech-to-text/transcripts/job-1')
})

test('a job that ElevenLabs does not know yet has no result', async () => {
  const { baseUrl } = await fakeService(404, { detail: 'not found' })
  expect(await new ElevenLabs({ apiKey: 'key', baseUrl }).collect('job-1')).toBeNull()
})

test('only messages that ElevenLabs signed are accepted', () => {
  const service = new ElevenLabs({ apiKey: 'key', webhookSecret: 'secret' })
  const sign = (body: string, secret = 'secret', time = Math.floor(Date.now() / 1000)) =>
    `t=${time},v0=${createHmac('sha256', secret).update(`${time}.${body}`).digest('hex')}`
  const metadata = { transcriptId: 'meeting-1' }
  const body = JSON.stringify({
    type: 'speech_to_text_transcription',
    data: { request_id: 'r', webhook_metadata: metadata, transcription: elevenLabsResult },
  })

  expect(service.receive(body, sign(body))).toEqual({ transcriptId: 'meeting-1', result: elevenLabsResult })
  expect(service.receive(`${body} `, sign(body))).toBeNull()
  expect(service.receive(body, sign(body, 'another secret'))).toBeNull()
  expect(service.receive(body, sign(body, 'secret', Math.floor(Date.now() / 1000) - 3_600))).toBeNull()
  expect(service.receive(body, 't=,v0=')).toBeNull()
  expect(service.receive(body, undefined)).toBeNull()
  expect(new ElevenLabs({ apiKey: 'key' }).receive(body, sign(body, ''))).toBeNull()

  vi.spyOn(console, 'error').mockImplementationOnce(() => {})
  const failure = JSON.stringify({ type: 'webhook_error', request_id: 'r', error_message: 'no', webhook_metadata: metadata })
  expect(service.receive(failure, sign(failure))).toEqual({ transcriptId: 'meeting-1', problem: 'service' })
})

test('AmiVoice gets the file, and the job has the words once it is completed', async () => {
  const { baseUrl, received } = await fakeService(200, { sessionid: 'job-1', text: '...' })
  const service = new AmiVoice({ apiKey: 'key', baseUrl })
  expect(await service.start(audio, signal)).toEqual({ jobId: 'job-1' })
  expect(received[0]).toMatchObject({ request: 'POST /v2/recognitions', headers: { authorization: 'Bearer key' } })
  expect([...received[0]!.form.keys()]).toEqual(['d', 'a'])
  expect(received[0]!.form.get('d')).toBe('grammarFileNames=-a2-ja-general loggingOptOut=True speakerDiarization=True')
  expect(await service.collect('job-1')).toBeNull()

  const token = { written: 'は', confidence: 1, starttime: 1578, endtime: 1834, spoken: 'は' }
  const completed = { status: 'completed', segments: [{ results: [{ tokens: [{ ...token, label: 'speaker0' }, token] }] }] }
  const done = await fakeService(200, completed)
  const result = await new AmiVoice({ apiKey: 'key', baseUrl: done.baseUrl }).collect('job-1')
  expect(service.words(result)).toEqual([
    { text: 'は', startMs: 1578, endMs: 1834, speaker: 'speaker0' },
    { text: 'は', startMs: 1578, endMs: 1834, speaker: null },
  ])
})

test('each kind of failure says what to do next', async () => {
  const failureOf = async (status: number, answer: object) => {
    const { baseUrl } = await fakeService(status, answer)
    const error = await new ElevenLabs({ apiKey: 'key', baseUrl }).start(audio, signal).catch((reason: unknown) => reason)
    const { problem, isTemporary } = error as TranscriptionError
    return [problem, isTemporary]
  }
  expect(await failureOf(400, {})).toEqual(['unsupported', false])
  expect(await failureOf(401, { detail: { status: 'quota_exceeded' } })).toEqual(['quota', false])
  expect(await failureOf(401, {})).toEqual(['service', false])
  expect(await failureOf(402, {})).toEqual(['quota', false])
  expect(await failureOf(429, {})).toEqual(['service', true])
  expect(await failureOf(503, {})).toEqual(['service', true])

  const offline = new AmiVoice({ apiKey: 'key', baseUrl: 'http://localhost:1' })
  await expect(offline.start(audio, signal)).rejects.toMatchObject({ problem: 'service', isTemporary: true })
  const { baseUrl } = await fakeService(200, { code: '-', message: 'received illegal service authorization' })
  await expect(new AmiVoice({ apiKey: 'wrong', baseUrl }).start(audio, signal)).rejects.toMatchObject({ problem: 'service' })
})

test('the environment chooses the service', () => {
  expect(chooseTranscriber({})).toBeNull()
  expect(chooseTranscriber({ ELEVENLABS_API_KEY: '' })).toBeNull()
  expect(chooseTranscriber({ ELEVENLABS_API_KEY: 'key' })).toMatchObject({ name: 'elevenlabs-scribe_v3', callsBack: false })
  expect(chooseTranscriber({ ELEVENLABS_API_KEY: 'key', ELEVENLABS_WEBHOOK_SECRET: 'secret' })?.callsBack).toBe(true)
  expect(chooseTranscriber({ ELEVENLABS_API_KEY: 'key', TRANSCRIBER: 'amivoice' })).toBeNull()
  expect(chooseTranscriber({ AMIVOICE_API_KEY: 'key', TRANSCRIBER: 'amivoice' })?.name).toBe('amivoice-a2-ja-general')
  expect(chooseTranscriber({ TRANSCRIBER: 'fixture' })?.name).toBe('fixture')
  expect(() => chooseTranscriber({ TRANSCRIBER: 'whisper' })).toThrow('must be one of')
})

test('the words of the fixture cover the sample without gaps in a paragraph', () => {
  const words = sampleWords()
  expect(words.map(({ text }) => text).join('')).toContain('それでは、来週の新機能リリースについて')
  expect(words[0]).toMatchObject({ startMs: 0, speaker: 'sato' })
  expect(words.at(-1)!.endMs).toBe(63_000)
  expect(words.every(({ startMs, endMs }, index) => startMs < endMs && startMs === (words[index - 1]?.endMs ?? 0))).toBe(true)
})

test('a recording is not sent again when the answer takes too long, because that could cost money twice', async () => {
  const server = createServer(() => {})
  await new Promise<void>((resolve) => server.listen(0, resolve))
  cleanUps.push(() => {
    server.closeAllConnections()
    server.close()
  })
  const url = `http://localhost:${(server.address() as AddressInfo).port}`
  const dispatcher = new Agent({ headersTimeout: 50 })
  const isTemporary = (method: string) =>
    request(url, { method, dispatcher }).then(
      () => 'an answer',
      (error: TranscriptionError) => error.isTemporary,
    )
  expect(await Promise.all([isTemporary('POST'), isTemporary('GET')])).toEqual([false, true])
})
