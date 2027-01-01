import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { encodeMessage, type UploadResponse } from '@minutely/protocol'
import { SyncProvider } from '@minutely/sync-client'
import { TRANSCRIPT_FIELD } from '@minutely/transcript/document'
import { WebSocket } from 'ws'
import * as Y from 'yjs'
import type { Identity } from './identity.ts'
import { MemoryStore } from './storage/memory-store.ts'
import type { OpenedTranscript } from './storage/store.ts'

/** Waits for a condition, checking often. Fails with a clear message instead of hanging. */
export async function until(what: string, condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = performance.now() + timeoutMs
  while (!condition()) {
    if (performance.now() > deadline) throw new Error(`timed out waiting until ${what}`)
    await sleep(2)
  }
}

export async function closeCode(socket: WebSocket): Promise<number> {
  const [code] = (await once(socket, 'close')) as [number]
  return code
}

/** A store in which every address is an empty transcript that anyone may edit. */
export class EmptyTranscripts extends MemoryStore {
  override async open(id: string): Promise<OpenedTranscript | null> {
    const document = Y.encodeStateAsUpdate(new Y.Doc())
    return (
      (await super.open(id)) ??
      (this.put(id, { title: id, ownerUid: 'nobody', linkRole: 'edit', document }), super.open(id))
    )
  }
}

/** In tests, a token is simply the name of the person. An empty one is not valid. */
export const namesAsTokens: Identity = { verify: async (token) => token || null }

export const testOptions = () => ({
  store: new EmptyTranscripts(),
  identity: namesAsTokens,
  template: { title: '定例会議', document: Y.encodeStateAsUpdate(new Y.Doc()) },
})

/** Signs in before anything else, for clients that do not know about signing in. */
export class SignedInWebSocket extends WebSocket {
  constructor(address: string | URL, protocols?: string | string[]) {
    super(address, protocols)
    this.once('open', () => this.send(encodeMessage({ type: 'sign-in', token: 'someone' })))
  }
}

/** Signs in to the local sign-in emulator as a new guest, and returns the token. */
export async function guestToken(): Promise<string> {
  const url = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo`
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ returnSecureToken: true }),
  })
  return ((await response.json()) as { idToken: string }).idToken
}

/** Creates a copy of the sample on a running server and returns its id. */
export async function createSample(server: string, token: string): Promise<string> {
  const response = await fetch(`${server}/transcripts`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  })
  if (!response.ok) throw new Error(`the server refused to create a transcript: ${response.status}`)
  return ((await response.json()) as { id: string }).id
}

/** A WAV file with a quiet tone. Long enough by default for the recording that the fixture answers with. */
export function toneRecording(seconds = 63, rate = 8_000): Buffer {
  const samples = Buffer.alloc(rate * seconds)
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = 128 + Math.round(8 * Math.sin((2 * Math.PI * 440 * index) / rate))
  }
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + samples.length, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // one channel
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate, 28)
  header.writeUInt16LE(1, 32)
  header.writeUInt16LE(8, 34) // bits per sample
  header.write('data', 36)
  header.writeUInt32LE(samples.length, 40)
  return Buffer.concat([header, samples])
}

/** Uploads a recording to a running server, and returns the id of its transcript. */
export async function createFromRecording(server: string, token: string, audio = toneRecording()): Promise<string> {
  const post = async <T>(path: string, body: object) => {
    const response = await fetch(server + path, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    })
    if (!response.ok) throw new Error(`${path} answered ${response.status}`)
    return (await response.json()) as T
  }
  const { upload, url } = await post<UploadResponse>('/uploads', { contentType: 'audio/wav', bytes: audio.length })
  await fetch(url, { method: 'PUT', body: new Uint8Array(audio) })
  return (await post<{ id: string }>('/recordings', { upload, title: '録音した会議' })).id
}

/** Adds paragraphs at the end of a transcript on a running server, as another person would. */
export async function addParagraphs(server: string, token: string, room: string, count: number): Promise<void> {
  const doc = new Y.Doc()
  const provider = new SyncProvider({ url: server.replace('http', 'ws'), room, doc, getToken: async () => token })
  provider.connect()
  await until('the transcript is there', () => provider.getState().loaded)
  const paragraphs = Array.from({ length: count }, (_, index) => {
    const paragraph = new Y.XmlElement<Record<string, string | number>>('segment')
    paragraph.setAttribute('segmentId', `added${index}`)
    paragraph.setAttribute('startMs', 60_000 + index * 1_000)
    paragraph.insert(0, [new Y.XmlText('来週の会議までに資料を準備します。')])
    return paragraph as Y.XmlElement
  })
  doc.getXmlFragment(TRANSCRIPT_FIELD).push(paragraphs)
  await until('the paragraphs are saved', () => provider.getState().saved)
  provider.destroy()
  doc.destroy()
}
