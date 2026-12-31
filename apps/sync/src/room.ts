import {
  CloseCode,
  decodeMessage,
  encodeMessage,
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
import type { SaveQueue } from './storage/save-queue.ts'

/** A name, a colour and a caret position fit many times over. */
const MAX_AWARENESS_BYTES = 16 * 1024

/** One connected client, as the room sees it. */
export interface Peer {
  send(message: Uint8Array): void
  close(code: number, reason: string): void
}

/** Tells when changes are safe. See {@link SaveQueue}. */
export type Saves = Pick<SaveQueue, 'whenSaved' | 'forget'>

interface Member {
  access: Access
  /** How many document messages have arrived on this connection. */
  received: number
}

interface AwarenessChange {
  added: number[]
  updated: number[]
  removed: number[]
}

/** One open transcript: the shared document, and everyone connected to it. */
export class Room {
  readonly doc: Y.Doc
  readonly #saves: Saves
  readonly #awareness: Awareness
  readonly #members = new Map<Peer, Member>()
  /** Which peer last spoke for each awareness client. */
  readonly #presence = new Map<number, Peer>()

  constructor(doc: Y.Doc, saves: Saves) {
    this.doc = doc
    this.#saves = saves
    this.#awareness = new Awareness(doc)
    // The server is not a participant.
    this.#awareness.setLocalState(null)
    doc.on('update', this.#onUpdate)
    this.#awareness.on('update', this.#onAwarenessUpdate)
  }

  get size(): number {
    return this.#members.size
  }

  join(peer: Peer, access: Access): void {
    this.#members.set(peer, { access, received: 0 })
    send(peer, { type: 'access', access })
    send(peer, { type: 'sync-step-1', stateVector: Y.encodeStateVector(this.doc) })
    this.#sendPresence(peer)
  }

  /** Applies a new role to someone who is already here. */
  setAccess(peer: Peer, access: Access): void {
    const member = this.#members.get(peer)
    if (!member) return
    const couldEdit = canEdit(member)
    member.access = access
    send(peer, { type: 'access', access })
    // Asking again gets what they changed while the server was turning it down.
    if (!couldEdit && canEdit(member)) {
      send(peer, { type: 'sync-step-1', stateVector: Y.encodeStateVector(this.doc) })
    }
  }

  leave(peer: Peer): void {
    this.#members.delete(peer)
    this.#saves.forget(peer)
    const gone = [...this.#presence].filter(([, owner]) => owner === peer).map(([id]) => id)
    removeAwarenessStates(this.#awareness, gone, null)
  }

  receive(peer: Peer, data: Uint8Array): void {
    const member = this.#members.get(peer)
    if (!member) return
    try {
      this.#handle(peer, member, decodeMessage(data))
    } catch (error) {
      console.warn('closing a connection after a message that could not be applied:', error)
      peer.close(CloseCode.InvalidMessage, 'invalid message')
    }
  }

  destroy(): void {
    this.doc.destroy()
  }

  #handle(peer: Peer, member: Member, message: Message): void {
    switch (message.type) {
      case 'sync-step-1': {
        const update = Y.encodeStateAsUpdate(this.doc, message.stateVector)
        return send(peer, { type: 'sync-step-2', update })
      }
      case 'sync-step-2':
      case 'update':
        return this.#change(peer, member, message.update)
      case 'awareness':
        if (message.update.length > MAX_AWARENESS_BYTES) throw new Error('presence is too large')
        return applyAwarenessUpdate(this.#awareness, message.update, peer)
      case 'query-awareness':
        return this.#sendPresence(peer)
      default:
        throw new Error(`a client cannot send ${message.type}`)
    }
  }

  #change(peer: Peer, member: Member, update: Uint8Array): void {
    member.received += 1
    // This is where the role is enforced. The page is read-only for viewers too,
    // but whoever uses a page can change it.
    if (!canEdit(member)) return
    Y.applyUpdate(this.doc, update, peer)
    const count = member.received
    this.#saves.whenSaved(peer, () => send(peer, { type: 'saved', count }))
  }

  #sendPresence(peer: Peer): void {
    const clients = [...this.#awareness.getStates().keys()]
    if (clients.length === 0) return
    send(peer, { type: 'awareness', update: encodeAwarenessUpdate(this.#awareness, clients) })
  }

  /** Runs only for changes that are new to the document, so nothing is sent on twice. */
  #onUpdate = (update: Uint8Array, origin: unknown): void => {
    const bytes = encodeMessage({ type: 'update', update })
    for (const peer of this.#members.keys()) if (peer !== origin) peer.send(bytes)
  }

  #onAwarenessUpdate = ({ added, updated, removed }: AwarenessChange, origin: unknown): void => {
    for (const id of removed) this.#presence.delete(id)
    // A client that reconnects takes its presence with it. Its old connection can
    // then time out without making the person disappear for everyone else.
    const owner = origin as Peer
    if (this.#members.has(owner)) for (const id of [...added, ...updated]) this.#presence.set(id, owner)

    // The sender gets its own presence back. Browsers cannot see WebSocket pings,
    // so this is how an idle client knows that its connection still works.
    const clients = [...added, ...updated, ...removed]
    const bytes = encodeMessage({
      type: 'awareness',
      update: encodeAwarenessUpdate(this.#awareness, clients),
    })
    for (const peer of this.#members.keys()) peer.send(bytes)
  }
}

function canEdit({ access }: Member): boolean {
  return access.role !== 'view'
}

function send(peer: Peer, message: Message): void {
  peer.send(encodeMessage(message))
}
