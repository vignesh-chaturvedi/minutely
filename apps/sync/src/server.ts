import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { CloseCode, decodeMessage, isRoomId, SCHEMA_VERSION, type LinkRole } from '@minutely/protocol'
import { WebSocketServer, type WebSocket } from 'ws'
import { createApi, type ApiOptions } from './api.ts'
import { accessFor, PoolFullError, RoomPool, type OpenRoom } from './room-pool.ts'
import type { Peer } from './room.ts'
import type { Files } from './storage/files.ts'
import type { SaveQueueOptions } from './storage/save-queue.ts'
import type { Transcriber } from './transcription/transcriber.ts'
import { Transcriptions, type TranscriptionsOptions } from './transcription/transcriptions.ts'

export interface SyncServerOptions extends Pick<ApiOptions, 'store' | 'identity' | 'template'> {
  /** Without these, recordings cannot be added. */
  recordings?: {
    files: Files
    transcriber: Transcriber
  } & Pick<TranscriptionsOptions, 'pollMs' | 'retryDelaysMs' | 'timeoutMs'>
  saving?: SaveQueueOptions
  pingIntervalMs?: number
  /** How long a new connection may take to say who it is. */
  signInTimeoutMs?: number
  /** The largest message a client may send. */
  maxMessageBytes?: number
  /** How much may wait to be sent to one client before it is cut off. */
  maxBufferedBytes?: number
  maxRooms?: number
  /** How long a room stays in memory after the last person leaves. */
  emptyRoomTtlMs?: number
}

export interface SyncServer {
  /** Starts the server and returns its port. */
  listen(port: number, host?: string): Promise<number>
  /** Disconnects everyone, saves everything and stops. Clients reconnect on their own. */
  close(): Promise<void>
  readonly roomCount: number
}

export function createSyncServer({
  store,
  identity,
  template,
  recordings,
  saving,
  pingIntervalMs = 30_000,
  signInTimeoutMs = 10_000,
  maxMessageBytes = 4 * 1024 * 1024,
  maxBufferedBytes = 8 * 1024 * 1024,
  maxRooms = 100,
  emptyRoomTtlMs = 30_000,
}: SyncServerOptions): SyncServer {
  const pool = new RoomPool({ store, saving, maxRooms, emptyRoomTtlMs })
  const alive = new WeakSet<WebSocket>()
  const transcriptions =
    recordings && new Transcriptions({ store, publish: (id, document) => pool.add(id, document), ...recordings })

  function accept(socket: WebSocket, roomId: string, schemaVersion: number): void {
    socket.on('error', () => socket.terminate())
    alive.add(socket)
    socket.on('pong', () => alive.add(socket))

    if (!(schemaVersion >= SCHEMA_VERSION)) {
      return socket.close(CloseCode.OutdatedClient, 'reload to get the current version')
    }
    // During a release the page can be newer than the server for a moment.
    if (schemaVersion > SCHEMA_VERSION) return socket.close(CloseCode.ServerBusy, 'try again later')

    const signInTimer = setTimeout(
      () => socket.close(CloseCode.NotSignedIn, 'sign in first'),
      signInTimeoutMs,
    )
    socket.once('close', () => clearTimeout(signInTimer))
    socket.once('message', (data) => {
      clearTimeout(signInTimer)
      void enter(socket, roomId, data as Buffer)
    })
  }

  /** Checks who this is and lets them in. */
  async function enter(socket: WebSocket, roomId: string, firstMessage: Buffer): Promise<void> {
    // The client does not wait for an answer before it sends more. Messages that are
    // here already are kept for later, and the rest stays in the network.
    const early: Buffer[] = []
    const keep = (data: unknown) => early.push(data as Buffer)
    socket.on('message', keep)
    socket.pause()

    const refusal = await admit(socket, roomId, firstMessage, () => {
      socket.off('message', keep)
      return early
    }).catch((error: unknown) => {
      if (!(error instanceof PoolFullError)) console.error('could not open a transcript:', error)
      return CloseCode.ServerBusy
    })
    socket.resume()
    if (refusal !== null) {
      socket.off('message', keep)
      socket.close(refusal)
    }
  }

  /** Returns the reason to refuse them, or null once they are in. */
  async function admit(
    socket: WebSocket,
    roomId: string,
    firstMessage: Buffer,
    takeEarly: () => Buffer[],
  ): Promise<number | null> {
    const token = readToken(firstMessage)
    const uid = token === null ? null : await identity.verify(token)
    if (uid === null) return CloseCode.NotSignedIn
    const entry = await pool.open(roomId)
    if (!entry) return CloseCode.NotFound
    const access = accessFor(entry.sharing, uid)
    if (!access) return CloseCode.NoAccess
    if (socket.readyState !== socket.OPEN) return null

    const peer = peerFor(socket)
    pool.join(entry, peer, uid, access)
    socket.on('close', () => pool.leave(entry, peer))
    for (const data of takeEarly()) entry.room.receive(peer, data)
    socket.on('message', (data) => entry.room.receive(peer, data as Buffer))
    return null
  }

  function peerFor(socket: WebSocket): Peer {
    return {
      send(message) {
        if (socket.readyState !== socket.OPEN) return
        // A client that cannot keep up would fill the server's memory. It
        // reconnects and asks for everything it missed in one message.
        if (socket.bufferedAmount > maxBufferedBytes) return socket.terminate()
        socket.send(message)
      },
      close: (code, reason) => socket.close(code, reason),
    }
  }

  /** Applies a new link role to everyone who is connected right now. */
  async function onLinkRoleChange(id: string, linkRole: LinkRole): Promise<void> {
    const entry: OpenRoom | null = await pool.peek(id)
    if (!entry) return
    entry.sharing = { ...entry.sharing, linkRole }
    for (const [peer, uid] of entry.people) {
      const access = accessFor(entry.sharing, uid)
      if (access) entry.room.setAccess(peer, access)
      else {
        // Out of the room first, because closing a connection takes a moment.
        pool.leave(entry, peer)
        peer.close(CloseCode.NoAccess, 'no longer shared')
      }
    }
  }

  const api = createApi({
    store,
    identity,
    template,
    onLinkRoleChange,
    recordings: recordings && transcriptions ? { ...recordings, transcriptions } : null,
  })
  const http = createServer(api)
  const sockets = new WebSocketServer({ noServer: true, maxPayload: maxMessageBytes })

  http.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    const roomId = /^\/rooms\/([^/]+)$/.exec(url.pathname)?.[1]
    if (!roomId || !isRoomId(roomId)) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
      return
    }
    sockets.handleUpgrade(request, socket, head, (webSocket) => {
      accept(webSocket, roomId, Number(url.searchParams.get('schema')))
    })
  })

  // A laptop that goes to sleep never says goodbye. Two missed pings end the connection.
  const pings = setInterval(() => {
    for (const socket of sockets.clients) {
      if (!alive.delete(socket)) socket.terminate()
      else socket.ping()
    }
  }, pingIntervalMs)
  pings.unref()

  return {
    get roomCount() {
      return pool.size
    },
    listen: (port, host) =>
      new Promise((resolve, reject) => {
        http.once('error', reject)
        http.listen(port, host, () => resolve((http.address() as AddressInfo).port))
      }),
    async close() {
      clearInterval(pings)
      const closed = new Promise((resolve) => http.close(resolve))
      for (const socket of sockets.clients) socket.close(CloseCode.ServerRestart, 'restarting')
      const giveUp = setTimeout(() => {
        for (const socket of sockets.clients) socket.terminate()
      }, 1_000)
      http.closeIdleConnections()
      await closed
      clearTimeout(giveUp)
      await transcriptions?.close()
      await pool.close()
    },
  }
}

function readToken(data: Buffer): string | null {
  try {
    const message = decodeMessage(data)
    return message.type === 'sign-in' ? message.token : null
  } catch {
    return null
  }
}
