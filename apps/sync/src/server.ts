import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { CloseCode, isRoomId, SCHEMA_VERSION, type HealthResponse } from '@minutely/protocol'
import { WebSocketServer, type WebSocket } from 'ws'
import { Room, type Peer } from './room.ts'

export interface SyncServerOptions {
  /** Returns the saved document of a room, or null to start an empty one. */
  loadDocument?: (roomId: string) => Uint8Array | null
  pingIntervalMs?: number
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
  /** Disconnects everyone and stops. Clients reconnect on their own. */
  close(): Promise<void>
  readonly roomCount: number
}

interface OpenRoom {
  room: Room
  expiry?: NodeJS.Timeout
}

export function createSyncServer({
  loadDocument = () => null,
  pingIntervalMs = 30_000,
  maxMessageBytes = 4 * 1024 * 1024,
  maxBufferedBytes = 8 * 1024 * 1024,
  maxRooms = 100,
  emptyRoomTtlMs = 10 * 60_000,
}: SyncServerOptions = {}): SyncServer {
  const rooms = new Map<string, OpenRoom>()
  const alive = new WeakSet<WebSocket>()

  function enterRoom(id: string): OpenRoom {
    let entry = rooms.get(id)
    if (!entry) {
      entry = { room: new Room(loadDocument(id)) }
      rooms.set(id, entry)
    }
    clearTimeout(entry.expiry)
    return entry
  }

  function leaveRoom(id: string, entry: OpenRoom): void {
    if (entry.room.size > 0) return
    entry.expiry = setTimeout(() => {
      rooms.delete(id)
      entry.room.destroy()
    }, emptyRoomTtlMs)
    entry.expiry.unref()
  }

  function accept(socket: WebSocket, roomId: string, schemaVersion: number): void {
    socket.on('error', () => socket.terminate())

    if (!(schemaVersion >= SCHEMA_VERSION)) {
      return socket.close(CloseCode.OutdatedClient, 'reload to get the current version')
    }
    // During a release the page can be newer than the server for a moment.
    const isNewer = schemaVersion > SCHEMA_VERSION
    if (isNewer || (!rooms.has(roomId) && rooms.size >= maxRooms)) {
      return socket.close(CloseCode.ServerBusy, 'try again later')
    }

    const entry = enterRoom(roomId)
    const peer: Peer = {
      send(message) {
        if (socket.readyState !== socket.OPEN) return
        // A client that cannot keep up would fill the server's memory. It
        // reconnects and asks for everything it missed in one message.
        if (socket.bufferedAmount > maxBufferedBytes) return socket.terminate()
        socket.send(message)
      },
      close: (code, reason) => socket.close(code, reason),
    }

    alive.add(socket)
    socket.on('pong', () => alive.add(socket))
    socket.on('message', (data) => entry.room.receive(peer, data as Buffer))
    socket.on('close', () => {
      entry.room.leave(peer)
      leaveRoom(roomId, entry)
    })
    entry.room.join(peer)
  }

  const http = createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/healthz') {
      const body: HealthResponse = { status: 'ok', schemaVersion: SCHEMA_VERSION }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify(body))
      return
    }
    response.writeHead(404).end()
  })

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
      return rooms.size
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
      for (const { room, expiry } of rooms.values()) {
        clearTimeout(expiry)
        room.destroy()
      }
      rooms.clear()
    },
  }
}
