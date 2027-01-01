import type { Access } from '@minutely/protocol'
import * as Y from 'yjs'
import { Room, type Peer } from './room.ts'
import { SaveQueue, type SaveQueueOptions } from './storage/save-queue.ts'
import type { Sharing, TranscriptStore } from './storage/store.ts'

export interface RoomPoolOptions {
  store: TranscriptStore
  saving?: SaveQueueOptions
  maxRooms: number
  /** How long a room stays in memory after the last person leaves. */
  emptyRoomTtlMs: number
}

export interface OpenRoom {
  readonly id: string
  readonly room: Room
  readonly saves: SaveQueue
  sharing: Sharing
  /** Who is here, by connection. */
  readonly people: Map<Peer, string>
  expiry?: NodeJS.Timeout
}

export class PoolFullError extends Error {}

/** What a person may do with a transcript, or null if they may not see it. */
export function accessFor({ ownerUid, linkRole }: Sharing, uid: string): Access | null {
  if (uid === ownerUid) return { role: 'owner', linkRole }
  return linkRole === 'none' ? null : { role: linkRole, linkRole }
}

/**
 * The transcripts that are in memory. Everyone who asks for the same one gets the
 * same room, and a room is only read again after its last save has finished.
 */
export class RoomPool {
  readonly #options: RoomPoolOptions
  readonly #rooms = new Map<string, Promise<OpenRoom | null>>()
  readonly #closing = new Map<string, Promise<void>>()

  constructor(options: RoomPoolOptions) {
    this.#options = options
  }

  get size(): number {
    return this.#rooms.size
  }

  /** Returns null if the transcript does not exist. */
  async open(id: string): Promise<OpenRoom | null> {
    await this.#closing.get(id)
    let opening = this.#rooms.get(id)
    if (!opening) {
      if (this.#rooms.size >= this.#options.maxRooms) throw new PoolFullError('too many open transcripts')
      opening = this.#load(id)
      this.#rooms.set(id, opening)
      opening.then(
        (entry) => entry ?? this.#rooms.delete(id),
        () => this.#rooms.delete(id),
      )
    }
    const entry = await opening
    if (entry) this.#expireIfEmpty(entry)
    return entry
  }

  join(entry: OpenRoom, peer: Peer, uid: string, access: Access): void {
    clearTimeout(entry.expiry)
    entry.people.set(peer, uid)
    entry.room.join(peer, access)
  }

  leave(entry: OpenRoom, peer: Peer): void {
    // Only the first time. By the second, this room may have made way for a new one.
    if (!entry.people.delete(peer)) return
    entry.room.leave(peer)
    this.#expireIfEmpty(entry)
  }

  /** Adds something to a transcript, and waits until that is saved. Returns false if it does not exist. */
  async add(id: string, update: Uint8Array): Promise<boolean> {
    const entry = await this.open(id)
    if (!entry) return false
    Y.applyUpdate(entry.room.doc, update)
    await new Promise<void>((resolve) => entry.saves.whenSaved({}, resolve))
    return true
  }

  /** The room, if it is in memory already. */
  async peek(id: string): Promise<OpenRoom | null> {
    return (await this.#rooms.get(id)?.catch(() => null)) ?? null
  }

  /** Saves everything and empties the pool. */
  async close(): Promise<void> {
    const entries = await Promise.all([...this.#rooms.values()].map((opening) => opening.catch(() => null)))
    this.#rooms.clear()
    await Promise.all([
      ...this.#closing.values(),
      ...entries.map(async (entry) => {
        if (!entry) return
        clearTimeout(entry.expiry)
        await entry.saves.close({ compact: false })
        entry.room.destroy()
      }),
    ])
  }

  async #load(id: string): Promise<OpenRoom | null> {
    const opened = await this.#options.store.open(id)
    if (!opened) return null
    const doc = new Y.Doc()
    Y.transact(doc, () => {
      for (const update of opened.updates) Y.applyUpdate(doc, update)
    })
    const saves = new SaveQueue(doc, opened.log, this.#options.saving)
    return { id, room: new Room(doc, saves), saves, sharing: opened.sharing, people: new Map() }
  }

  #expireIfEmpty(entry: OpenRoom): void {
    clearTimeout(entry.expiry)
    if (entry.people.size > 0) return
    entry.expiry = setTimeout(() => this.#unload(entry), this.#options.emptyRoomTtlMs)
    entry.expiry.unref()
  }

  #unload(entry: OpenRoom): void {
    this.#rooms.delete(entry.id)
    const closed = entry.saves.close({ compact: true }).then(() => {
      entry.room.destroy()
      this.#closing.delete(entry.id)
    })
    this.#closing.set(entry.id, closed)
  }
}
