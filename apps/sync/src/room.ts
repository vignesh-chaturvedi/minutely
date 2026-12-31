import { CloseCode, decodeMessage, encodeMessage, type Message } from '@minutely/protocol'
import {
  applyAwarenessUpdate,
  Awareness,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from 'y-protocols/awareness'
import * as Y from 'yjs'

/** A name, a colour and a caret position fit many times over. */
const MAX_AWARENESS_BYTES = 16 * 1024

/** One connected client, as the room sees it. */
export interface Peer {
  send(message: Uint8Array): void
  close(code: number, reason: string): void
}

interface AwarenessChange {
  added: number[]
  updated: number[]
  removed: number[]
}

/** One open transcript: the shared document, and everyone connected to it. */
export class Room {
  readonly doc = new Y.Doc()
  readonly #awareness = new Awareness(this.doc)
  readonly #peers = new Set<Peer>()
  /** Which peer last spoke for each awareness client. */
  readonly #presence = new Map<number, Peer>()

  constructor(saved: Uint8Array | null) {
    if (saved) Y.applyUpdate(this.doc, saved)
    // The server is not a participant.
    this.#awareness.setLocalState(null)
    this.doc.on('update', this.#onUpdate)
    this.#awareness.on('update', this.#onAwarenessUpdate)
  }

  get size(): number {
    return this.#peers.size
  }

  join(peer: Peer): void {
    this.#peers.add(peer)
    send(peer, { type: 'sync-step-1', stateVector: Y.encodeStateVector(this.doc) })
    this.#sendPresence(peer)
  }

  leave(peer: Peer): void {
    this.#peers.delete(peer)
    const gone = [...this.#presence].filter(([, owner]) => owner === peer).map(([id]) => id)
    removeAwarenessStates(this.#awareness, gone, null)
  }

  receive(peer: Peer, data: Uint8Array): void {
    try {
      this.#handle(peer, decodeMessage(data))
    } catch (error) {
      console.warn('closing a connection after a message that could not be applied:', error)
      peer.close(CloseCode.InvalidMessage, 'invalid message')
    }
  }

  destroy(): void {
    this.doc.destroy()
  }

  #handle(peer: Peer, message: Message): void {
    switch (message.type) {
      case 'sync-step-1': {
        const update = Y.encodeStateAsUpdate(this.doc, message.stateVector)
        return send(peer, { type: 'sync-step-2', update })
      }
      case 'sync-step-2':
      case 'update':
        return Y.applyUpdate(this.doc, message.update, peer)
      case 'awareness':
        if (message.update.length > MAX_AWARENESS_BYTES) throw new Error('presence is too large')
        return applyAwarenessUpdate(this.#awareness, message.update, peer)
      case 'query-awareness':
        return this.#sendPresence(peer)
    }
  }

  #sendPresence(peer: Peer): void {
    const clients = [...this.#awareness.getStates().keys()]
    if (clients.length === 0) return
    send(peer, { type: 'awareness', update: encodeAwarenessUpdate(this.#awareness, clients) })
  }

  /** Runs only for changes that are new to the document, so nothing is sent on twice. */
  #onUpdate = (update: Uint8Array, origin: unknown): void => {
    const bytes = encodeMessage({ type: 'update', update })
    for (const peer of this.#peers) if (peer !== origin) peer.send(bytes)
  }

  #onAwarenessUpdate = ({ added, updated, removed }: AwarenessChange, origin: unknown): void => {
    for (const id of removed) this.#presence.delete(id)
    // A client that reconnects takes its presence with it. Its old connection can
    // then time out without making the person disappear for everyone else.
    const owner = origin as Peer
    if (this.#peers.has(owner)) for (const id of [...added, ...updated]) this.#presence.set(id, owner)

    // The sender gets its own presence back. Browsers cannot see WebSocket pings,
    // so this is how an idle client knows that its connection still works.
    const clients = [...added, ...updated, ...removed]
    const bytes = encodeMessage({
      type: 'awareness',
      update: encodeAwarenessUpdate(this.#awareness, clients),
    })
    for (const peer of this.#peers) peer.send(bytes)
  }
}

function send(peer: Peer, message: Message): void {
  peer.send(encodeMessage(message))
}
