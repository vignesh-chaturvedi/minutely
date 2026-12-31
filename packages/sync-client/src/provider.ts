import {
  decodeMessage,
  encodeMessage,
  isFinalClose,
  SCHEMA_VERSION,
  type Access,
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
  /** Whether the server has confirmed that every edit made here is in the database. */
  saved: boolean
  /** What we may do. Null until the server says so. */
  access: Access | null
  /** Why the server refused the connection. */
  closeCode: number | null
}

export interface SyncProviderOptions {
  /** Address of the sync server, such as ws://localhost:1234. */
  url: string
  room: string
  doc: Y.Doc
  /** Returns a token that says who we are. Asked again for every connection. */
  getToken?: () => Promise<string>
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
  readonly #getToken: SyncProviderOptions['getToken']
  readonly #WebSocket: typeof WebSocket
  readonly #random: () => number
  readonly #listeners = new Set<() => void>()

  #state: SyncState = {
    status: 'connecting',
    loaded: false,
    saved: true,
    access: null,
    closeCode: null,
  }
  #wanted = false
  #socket: WebSocket | null = null
  #failures = 0
  #retry: ReturnType<typeof setTimeout> | undefined
  #check: ReturnType<typeof setInterval> | undefined
  #silentChecks = 0
  /** Document messages sent on this connection, and how many of them are saved. */
  #sent = 0
  #savedCount = 0
  /** Whether the server got everything it was missing when we connected. */
  #caughtUp = false
  /** Whether the connection is open and the server knows who we are. */
  #isReady = false
  /** What others did since {@link hold}, and what we did. Null while nothing has to wait. */
  #held: { incoming: (() => void)[]; outgoing: Uint8Array[] } | null = null

  constructor({
    url,
    room,
    doc,
    getToken,
    WebSocket = globalThis.WebSocket,
    random = Math.random,
  }: SyncProviderOptions) {
    this.#url = `${url}/rooms/${room}?schema=${SCHEMA_VERSION}`
    this.#getToken = getToken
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

  /**
   * Until {@link release}, others do not see our edits, and we do not see anything that
   * they do. This is like a slow connection for both, and Yjs merges late edits like any others.
   */
  hold(): void {
    if (this.#held) return
    this.#held = { incoming: [], outgoing: [] }
    this.#setPresenceSeen(Infinity)
  }

  /** Edits made in {@link afterEach}, which runs after each change by others, go out with ours. */
  release(afterEach = (): void => {}): void {
    if (!this.#held) return
    this.#setPresenceSeen(Date.now())
    const { incoming, outgoing } = this.#held
    for (const apply of incoming) {
      apply()
      afterEach()
    }
    this.#held = null
    if (outgoing.length > 0) this.#sendChange('update', Y.mergeUpdates(outgoing))
  }

  destroy(): void {
    this.release()
    this.disconnect()
    this.doc.off('update', this.#onUpdate)
    this.awareness.off('update', this.#onAwarenessUpdate)
    this.awareness.destroy()
    this.#listeners.clear()
  }

  #whenReleased(apply: () => void): void {
    if (this.#held) this.#held.incoming.push(apply)
    else apply()
  }

  /** Yjs drops people it has not heard from for 30 seconds. While news is held, that means nothing. */
  #setPresenceSeen(lastUpdated: number): void {
    for (const [id, meta] of this.awareness.meta) {
      if (id !== this.doc.clientID) meta.lastUpdated = lastUpdated
    }
  }

  #open(): void {
    const socket = new this.#WebSocket(this.#url)
    this.#socket = socket
    socket.binaryType = 'arraybuffer'
    socket.onopen = () => (this.#getToken ? void this.#signIn(socket, this.#getToken) : this.#greet())
    socket.onmessage = (event: MessageEvent<ArrayBuffer>) => this.#receive(new Uint8Array(event.data))
    socket.onclose = (event) => this.#closed(event.code)
    this.#silentChecks = 0
    this.#sent = 0
    this.#savedCount = 0
    this.#caughtUp = false
    this.#isReady = false
    this.#check = setInterval(this.#checkConnection, CHECK_INTERVAL_MS)
  }

  /** The server ignores everything before the sign-in, so nothing may be sent earlier. */
  async #signIn(socket: WebSocket, getToken: () => Promise<string>): Promise<void> {
    const token = await getToken().catch(() => null)
    // The connection can end while we wait.
    if (socket !== this.#socket || socket.readyState !== this.#WebSocket.OPEN) return
    if (token === null) return this.#drop()
    socket.send(encodeMessage({ type: 'sign-in', token }) as Uint8Array<ArrayBuffer>)
    this.#greet()
  }

  #greet(): void {
    this.#isReady = true
    this.#askForChanges()
    // Setting the same state again gives it a newer clock. The server then knows that
    // this connection replaces the old one, even if it has not noticed the old one die.
    this.awareness.setLocalState(this.awareness.getLocalState())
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
    this.#whenReleased(() => {
      const others = [...this.awareness.meta.keys()].filter((id) => id !== this.doc.clientID)
      removeAwarenessStates(this.awareness, others, this)
      for (const id of others) this.awareness.meta.delete(id)
    })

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
      case 'access':
        return this.#setState({ access: message.access })
      case 'sync-step-1':
        return this.#answer(this.#socket, message.stateVector)
      case 'sync-step-2':
        this.#failures = 0
        this.#setState({ status: 'online' })
        return this.#whenReleased(() => {
          Y.applyUpdate(this.doc, message.update, this)
          this.#setState({ loaded: true })
        })
      case 'saved':
        this.#savedCount = message.count
        if (this.#caughtUp && this.#savedCount === this.#sent) this.#setState({ saved: true })
        return
      case 'update':
        return this.#whenReleased(() => Y.applyUpdate(this.doc, message.update, this))
      case 'awareness':
        return this.#whenReleased(() => applyAwarenessUpdate(this.awareness, message.update, this))
      case 'query-awareness':
        return this.#sendPresence()
    }
  }

  /** Tells the server what it is missing. That includes our held edits, so it has to wait like them. */
  #answer(socket: WebSocket | null, stateVector: Uint8Array): void {
    this.#whenReleased(() => {
      if (!this.canEdit || socket !== this.#socket) return
      this.#sendChange('sync-step-2', Y.encodeStateAsUpdate(this.doc, stateVector))
      this.#caughtUp = true
    })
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
    if (origin === this) return
    this.#setState({ saved: false })
    if (this.#held) this.#held.outgoing.push(update)
    else this.#sendChange('update', update)
  }

  /** The server turns down changes from viewers, so they are not sent at all. */
  get canEdit(): boolean {
    return this.#state.access?.role !== 'view'
  }

  #sendChange(type: 'update' | 'sync-step-2', update: Uint8Array): void {
    if (this.canEdit && this.#send({ type, update })) this.#sent += 1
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
  #send(message: Message): boolean {
    if (!this.#isReady || this.#socket?.readyState !== this.#WebSocket.OPEN) return false
    this.#socket.send(encodeMessage(message) as Uint8Array<ArrayBuffer>)
    return true
  }

  #setState(change: Partial<SyncState>): void {
    const next = { ...this.#state, ...change }
    const keys = Object.keys(change) as (keyof SyncState)[]
    if (keys.every((key) => next[key] === this.#state[key])) return
    this.#state = next
    for (const listener of this.#listeners) listener()
  }
}
