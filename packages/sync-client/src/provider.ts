import {
  decodeMessage,
  encodeMessage,
  isFinalClose,
  SCHEMA_VERSION,
  type Message,
} from '@minutely/protocol'
import {
  applyAwarenessUpdate,
  Awareness,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from 'y-protocols/awareness'
import * as Y from 'yjs'
import { reconnectDelay } from './backoff.ts'

/**
 * How often to check that the server still answers. Our own presence comes back
 * every 15 seconds, so a healthy connection is never silent for this long.
 */
const CHECK_INTERVAL_MS = 20_000

export type SyncStatus = 'connecting' | 'online' | 'offline' | 'refused'

export interface SyncState {
  status: SyncStatus
  /** Whether the document has arrived at least once. */
  loaded: boolean
  /** Why the server refused the connection. */
  closeCode: number | null
}

export interface SyncProviderOptions {
  /** Address of the sync server, such as ws://localhost:1234. */
  url: string
  room: string
  doc: Y.Doc
  WebSocket?: typeof WebSocket
  random?: () => number
}

interface AwarenessChange {
  added: number[]
  updated: number[]
  removed: number[]
}

/** Keeps a Yjs document in sync with the server, and reconnects when the network drops. */
export class SyncProvider {
  readonly doc: Y.Doc
  readonly awareness: Awareness
  readonly #url: string
  readonly #WebSocket: typeof WebSocket
  readonly #random: () => number
  readonly #listeners = new Set<() => void>()

  #state: SyncState = { status: 'connecting', loaded: false, closeCode: null }
  #wanted = false
  #socket: WebSocket | null = null
  #failures = 0
  #retry: ReturnType<typeof setTimeout> | undefined
  #check: ReturnType<typeof setInterval> | undefined
  #silentChecks = 0

  constructor({ url, room, doc, WebSocket = globalThis.WebSocket, random = Math.random }: SyncProviderOptions) {
    this.#url = `${url}/rooms/${room}?schema=${SCHEMA_VERSION}`
    this.#WebSocket = WebSocket
    this.#random = random
    this.doc = doc
    this.awareness = new Awareness(doc)
    doc.on('update', this.#onUpdate)
    this.awareness.on('update', this.#onAwarenessUpdate)
  }

  /** The current state. A new object each time it changes. */
  getState = (): SyncState => this.#state

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  connect(): void {
    if (this.#wanted) return
    this.#wanted = true
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.#retryNow)
      window.addEventListener('offline', this.#onNetworkLost)
      document.addEventListener('visibilitychange', this.#retryNow)
    }
    this.#open()
  }

  disconnect(): void {
    if (!this.#wanted) return
    this.#wanted = false
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.#retryNow)
      window.removeEventListener('offline', this.#onNetworkLost)
      document.removeEventListener('visibilitychange', this.#retryNow)
    }
    clearTimeout(this.#retry)
    this.#retry = undefined
    if (this.#socket) this.#drop()
  }

  destroy(): void {
    this.disconnect()
    this.doc.off('update', this.#onUpdate)
    this.awareness.off('update', this.#onAwarenessUpdate)
    this.awareness.destroy()
    this.#listeners.clear()
  }

  #open(): void {
    const socket = new this.#WebSocket(this.#url)
    this.#socket = socket
    socket.binaryType = 'arraybuffer'
    socket.onopen = () => {
      this.#askForChanges()
      // Setting the same state again gives it a newer clock. The server then knows that
      // this connection replaces the old one, even if it has not noticed the old one die.
      this.awareness.setLocalState(this.awareness.getLocalState())
    }
    socket.onmessage = (event: MessageEvent<ArrayBuffer>) => this.#receive(new Uint8Array(event.data))
    socket.onclose = (event) => this.#closed(event.code)
    this.#silentChecks = 0
    this.#check = setInterval(this.#checkConnection, CHECK_INTERVAL_MS)
  }

  /** Gives up on the current connection without waiting for the network to agree. */
  #drop(): void {
    const socket = this.#socket
    if (!socket) return
    socket.onopen = socket.onmessage = socket.onclose = null
    socket.close()
    this.#closed(null)
  }

  #closed(code: number | null): void {
    this.#socket = null
    clearInterval(this.#check)
    // Without a connection we no longer know who else is here. Their clocks are forgotten
    // too. Otherwise the same people would look like old news after reconnecting, and stay
    // hidden until their next refresh, up to 15 seconds later.
    const others = [...this.awareness.meta.keys()].filter((id) => id !== this.doc.clientID)
    removeAwarenessStates(this.awareness, others, this)
    for (const id of others) this.awareness.meta.delete(id)

    if (code !== null && isFinalClose(code)) {
      this.disconnect()
      return this.#setState({ status: 'refused', closeCode: code })
    }
    this.#setState({ status: 'offline' })
    if (!this.#wanted) return
    this.#failures += 1
    this.#retry = setTimeout(this.#retryNow, reconnectDelay(this.#failures, this.#random))
  }

  #retryNow = (): void => {
    if (this.#retry === undefined) return
    clearTimeout(this.#retry)
    this.#retry = undefined
    this.#open()
  }

  #onNetworkLost = (): void => this.#drop()

  /**
   * After a laptop wakes up, a dead connection can look open for minutes. If the
   * server has been silent, ask it something. If it stays silent, reconnect.
   */
  #checkConnection = (): void => {
    this.#silentChecks += 1
    if (this.#silentChecks === 2) this.#askForChanges()
    else if (this.#silentChecks > 2) this.#drop()
  }

  #receive(data: Uint8Array): void {
    this.#silentChecks = 0
    const message = decodeMessage(data)
    switch (message.type) {
      case 'sync-step-1': {
        const update = Y.encodeStateAsUpdate(this.doc, message.stateVector)
        return this.#send({ type: 'sync-step-2', update })
      }
      case 'sync-step-2':
        Y.applyUpdate(this.doc, message.update, this)
        this.#failures = 0
        return this.#setState({ status: 'online', loaded: true })
      case 'update':
        return Y.applyUpdate(this.doc, message.update, this)
      case 'awareness':
        return applyAwarenessUpdate(this.awareness, message.update, this)
      case 'query-awareness':
        return this.#sendPresence()
    }
  }

  #askForChanges(): void {
    this.#send({ type: 'sync-step-1', stateVector: Y.encodeStateVector(this.doc) })
  }

  #sendPresence(): void {
    if (this.awareness.getLocalState() === null) return
    const update = encodeAwarenessUpdate(this.awareness, [this.doc.clientID])
    this.#send({ type: 'awareness', update })
  }

  #onUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin !== this) this.#send({ type: 'update', update })
  }

  /**
   * Each client speaks only for itself. This also runs when the server thinks we
   * have left: Yjs then raises our own clock, and sending that puts us back.
   */
  #onAwarenessUpdate = ({ added, updated, removed }: AwarenessChange): void => {
    const own = this.doc.clientID
    if (added.includes(own) || updated.includes(own) || removed.includes(own)) this.#sendPresence()
  }

  /** Anything not sent while offline is covered by the sync steps after reconnecting. */
  #send(message: Message): void {
    if (this.#socket?.readyState !== this.#WebSocket.OPEN) return
    this.#socket.send(encodeMessage(message) as Uint8Array<ArrayBuffer>)
  }

  #setState(change: Partial<SyncState>): void {
    const next = { ...this.#state, ...change }
    if (next.status === this.#state.status && next.loaded === this.#state.loaded) return
    this.#state = next
    for (const listener of this.#listeners) listener()
  }
}
