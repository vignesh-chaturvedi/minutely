import type { IncomingMessage, ServerResponse } from 'node:http'
import { isLinkRole, isRoomId, SCHEMA_VERSION, type HealthResponse, type LinkRole } from '@minutely/protocol'
import type { Identity } from './identity.ts'
import type { NewTranscript, TranscriptStore } from './storage/store.ts'

export interface ApiOptions {
  store: TranscriptStore
  identity: Identity
  /** What a new transcript contains. */
  template: Pick<NewTranscript, 'title' | 'document'>
  onLinkRoleChange(id: string, linkRole: LinkRole): Promise<void>
}

const MAX_BODY_BYTES = 1_024

/** Signed-in requests carry a token and no cookies, so any website may send them. */
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-allow-methods': 'GET, POST, PATCH',
  'access-control-max-age': '86400',
}

class HttpError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** The few things that happen outside a transcript: creating, listing and sharing. */
export function createApi({ store, identity, template, onLinkRoleChange }: ApiOptions) {
  async function route(request: IncomingMessage): Promise<object> {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost')
    const endpoint = `${request.method} ${pathname}`

    if (endpoint === 'GET /healthz') {
      return { status: 'ok', schemaVersion: SCHEMA_VERSION } satisfies HealthResponse
    }
    if (endpoint === 'GET /transcripts') {
      return { transcripts: await store.listOwned(await personOf(request)) }
    }
    if (endpoint === 'POST /transcripts') {
      const ownerUid = await personOf(request)
      return { id: await store.create({ ...template, ownerUid, linkRole: 'edit' }) }
    }

    const id = /^PATCH \/transcripts\/([^/]+)$/.exec(endpoint)?.[1]
    if (!id || !isRoomId(id)) throw new HttpError(404, 'not found')
    const uid = await personOf(request)
    const { linkRole } = (await readJson(request)) as { linkRole?: unknown }
    if (!isLinkRole(linkRole)) throw new HttpError(400, 'linkRole must be edit, view or none')
    const result = await store.setLinkRole(id, uid, linkRole)
    if (result === 'not-found') throw new HttpError(404, 'not found')
    if (result === 'not-owner') throw new HttpError(403, 'only the owner can change who has access')
    await onLinkRoleChange(id, linkRole)
    return { linkRole }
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

async function readJson(request: IncomingMessage): Promise<object> {
  let text = ''
  for await (const chunk of request.setEncoding('utf8')) {
    text += chunk
    if (text.length > MAX_BODY_BYTES) throw new HttpError(413, 'too large')
  }
  try {
    const value: unknown = JSON.parse(text)
    if (typeof value === 'object' && value !== null) return value
  } catch {
    // Handled below, like any other wrong value.
  }
  throw new HttpError(400, 'send a JSON object')
}
