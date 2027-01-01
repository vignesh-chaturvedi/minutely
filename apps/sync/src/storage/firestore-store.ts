import { randomUUID } from 'node:crypto'
import type { LinkRole, RecordingStatus, TranscriptSummary } from '@minutely/protocol'
import {
  FieldPath,
  GrpcStatus,
  Timestamp,
  type DocumentReference,
  type Firestore,
} from 'firebase-admin/firestore'
import {
  MAX_BLOB_BYTES,
  splitBytes,
  type DocumentLog,
  type NewTranscript,
  type OpenedTranscript,
  type Recording,
  type Sharing,
  type TranscriptDetails,
  type TranscriptStore,
} from './store.ts'

/*
 * transcripts/{id}                 title, ownerUid, linkRole, createdAt, snapshot, recording
 * transcripts/{id}/updates/{n}     data, createdAt      one saved change
 * transcripts/{id}/snapshots/{s}   data, createdAt      one piece of a snapshot
 */

interface SnapshotInfo {
  id: string
  pieces: number
  bytes: number
  /** The last entry number in use when it was made, so that numbers keep growing. */
  lastEntry: number
}

interface TranscriptDocument extends Sharing {
  title: string
  createdAt: Timestamp
  snapshot: SnapshotInfo | null
  /** Missing if the transcript was not made from a recording. */
  recording?: Recording
}

interface Blob {
  data: Buffer
  createdAt: Timestamp
}

const LIST_LIMIT = 20
const DAY_MS = 24 * 60 * 60_000

/** Padded, because Firestore sorts document names as text. */
const entryName = (number: number) => String(number).padStart(10, '0')
const pieceName = (snapshotId: string, index: number) => `${snapshotId}-${index}`
const blob = (data: Uint8Array): Blob => ({ data: Buffer.from(data), createdAt: Timestamp.now() })

const hasStatus = (error: unknown, status: GrpcStatus) => (error as { code?: unknown }).code === status

export class FirestoreStore implements TranscriptStore {
  readonly #firestore: Firestore

  constructor(firestore: Firestore) {
    this.#firestore = firestore
  }

  get #transcripts() {
    return this.#firestore.collection('transcripts')
  }

  async create({ title, ownerUid, linkRole, document, recording }: NewTranscript): Promise<string> {
    const transcript = this.#transcripts.doc()
    const fields: TranscriptDocument = {
      title,
      ownerUid,
      linkRole,
      createdAt: Timestamp.now(),
      snapshot: null,
      ...(recording && { recording }),
    }
    // Both or neither, so there is never a transcript without its text.
    const batch = this.#firestore.batch()
    batch.create(transcript, fields)
    batch.create(transcript.collection('updates').doc(entryName(1)), blob(document))
    await batch.commit()
    return transcript.id
  }

  async listOwned(uid: string): Promise<TranscriptSummary[]> {
    const { docs } = await this.#transcripts
      .where('ownerUid', '==', uid)
      .orderBy('createdAt', 'desc')
      .limit(LIST_LIMIT)
      .select('title', 'createdAt', 'recording')
      .get()
    return docs.map((doc) => {
      const { title, createdAt, recording } = doc.data() as TranscriptDocument
      return {
        id: doc.id,
        title,
        createdAt: createdAt.toDate().toISOString(),
        recording: recording ? { status: recording.status, durationMs: recording.durationMs } : null,
      }
    })
  }

  setLinkRole(id: string, uid: string, linkRole: LinkRole): Promise<'done' | 'not-owner' | 'not-found'> {
    const ref = this.#transcripts.doc(id)
    return this.#firestore.runTransaction(async (transaction) => {
      const transcript = await transaction.get(ref)
      if (!transcript.exists) return 'not-found'
      if (transcript.get('ownerUid') !== uid) return 'not-owner'
      transaction.update(ref, { linkRole })
      return 'done'
    })
  }

  async details(id: string): Promise<TranscriptDetails | null> {
    const transcript = await this.#transcripts.doc(id).get()
    if (!transcript.exists) return null
    const { title, ownerUid, linkRole, recording } = transcript.data() as TranscriptDocument
    return { title, sharing: { ownerUid, linkRole }, recording: recording ?? null }
  }

  updateRecording(id: string, expected: RecordingStatus, changes: Partial<Recording>): Promise<boolean> {
    const ref = this.#transcripts.doc(id)
    return this.#firestore.runTransaction(async (transaction) => {
      const { recording } = ((await transaction.get(ref)).data() ?? {}) as Partial<TranscriptDocument>
      if (recording?.status !== expected) return false
      transaction.update(ref, { recording: { ...recording, ...changes } })
      return true
    })
  }

  async open(id: string): Promise<OpenedTranscript | null> {
    const ref = this.#transcripts.doc(id)
    const contents = await readContents(ref)
    if (!contents) return null
    const { ownerUid, linkRole } = contents.fields
    return {
      sharing: { ownerUid, linkRole },
      updates: contents.updates,
      log: new FirestoreLog(ref, contents),
    }
  }
}

interface Entry {
  number: number
  bytes: number
  /** When this exact version was written. */
  writtenAt: Timestamp
}

interface Contents {
  fields: TranscriptDocument
  entries: Entry[]
  updates: Uint8Array[]
}

/**
 * Reads everything as it was at one moment, so that a compaction on another server
 * cannot remove a piece halfway through.
 *
 * It reads every entry, including any numbered lower than the snapshot. An older
 * server that does not know about the snapshot yet can still write one of those.
 */
function readContents(ref: DocumentReference): Promise<Contents | null> {
  return ref.firestore.runTransaction(
    async (transaction) => {
      const transcript = await transaction.get(ref)
      if (!transcript.exists) return null
      const fields = transcript.data() as TranscriptDocument
      const { snapshot } = fields

      const names = Array.from({ length: snapshot?.pieces ?? 0 }, (_, index) => pieceName(snapshot!.id, index))
      const [pieces, log] = await Promise.all([
        names.length === 0
          ? []
          : transaction.getAll(...names.map((name) => ref.collection('snapshots').doc(name))),
        transaction.get(ref.collection('updates').orderBy(FieldPath.documentId())),
      ])

      const updates = log.docs.map((entry) => (entry.data() as Blob).data)
      if (snapshot) {
        const document = Buffer.concat(pieces.map((piece) => (piece.data() as Blob | undefined)?.data ?? Buffer.of()))
        // Refusing to open it is better than showing a transcript with a hole in it.
        if (document.length !== snapshot.bytes) throw new Error(`the snapshot of ${ref.path} is incomplete`)
        updates.unshift(document)
      }
      const entries = log.docs.map((entry) => ({
        number: Number(entry.id),
        bytes: (entry.data() as Blob).data.length,
        writtenAt: entry.updateTime,
      }))
      return { fields, entries, updates }
    },
    { readOnly: true },
  )
}

class FirestoreLog implements DocumentLog {
  readonly #ref: DocumentReference
  #snapshot: SnapshotInfo | null = null
  /** The saved changes whose contents this server has. Only these may ever be deleted. */
  #entries = new Map<number, Entry>()
  #nextNumber = 1
  bytes = 0

  constructor(ref: DocumentReference, contents: Contents) {
    this.#ref = ref
    this.#adopt(contents)
  }

  get entries(): number {
    return this.#entries.size
  }

  async append(update: Uint8Array): Promise<Uint8Array[]> {
    const others: Uint8Array[] = []
    for (;;) {
      const number = this.#nextNumber
      const ref = this.#updates.doc(entryName(number))
      try {
        const { writeTime } = await ref.create(blob(update))
        this.#remember({ number, bytes: update.length, writtenAt: writeTime })
        return others
      } catch (error) {
        if (!hasStatus(error, GrpcStatus.ALREADY_EXISTS)) throw error
      }

      // The number is taken. Either our own first attempt arrived and only its answer
      // got lost, or another server is writing to this transcript too.
      const { docs } = await this.#updates.orderBy(FieldPath.documentId()).startAt(entryName(number)).get()
      let isOurs = false
      for (const entry of docs) {
        const { data } = entry.data() as Blob
        this.#remember({ number: Number(entry.id), bytes: data.length, writtenAt: entry.updateTime })
        if (data.equals(update)) isOurs = true
        else others.push(data)
      }
      if (isOurs) return others
    }
  }

  async compact(document: Uint8Array): Promise<Uint8Array[] | null> {
    const included = [...this.#entries.values()]
    const previous = this.#snapshot
    const next: SnapshotInfo = {
      id: randomUUID(),
      pieces: Math.ceil(document.length / MAX_BLOB_BYTES),
      bytes: document.length,
      lastEntry: this.#nextNumber - 1,
    }

    // 1. Write the new snapshot next to the old one. Nobody reads it yet.
    await Promise.all(
      splitBytes(document, MAX_BLOB_BYTES).map((data, index) =>
        this.#snapshots.doc(pieceName(next.id, index)).create(blob(data)),
      ),
    )

    // 2. Switch to it, unless another server has already replaced the old one.
    const isCurrent = await this.#ref.firestore.runTransaction(async (transaction) => {
      const transcript = await transaction.get(this.#ref)
      const current = transcript.get('snapshot') as SnapshotInfo | null
      if (current?.id === next.id) return true // An earlier attempt worked, but its answer got lost.
      if (current?.id !== previous?.id) return false
      transaction.update(this.#ref, { snapshot: next })
      return true
    })
    if (!isCurrent) {
      const contents = await readContents(this.#ref)
      if (!contents) throw new Error(`${this.#ref.path} no longer exists`)
      this.#adopt(contents)
      await this.#cleanUp([], next)
      return contents.updates
    }
    this.#snapshot = next
    this.#entries.clear()
    this.bytes = 0

    // 3. Remove what the new snapshot replaces. If this stops halfway, the rest is
    // read once more by the next server and removed by its first compaction.
    await this.#cleanUp(included, previous)
    return null
  }

  get #updates() {
    return this.#ref.collection('updates')
  }

  get #snapshots() {
    return this.#ref.collection('snapshots')
  }

  #adopt({ fields, entries }: Contents): void {
    this.#snapshot = fields.snapshot
    this.#entries.clear()
    this.bytes = 0
    this.#nextNumber = Math.max(this.#nextNumber, (fields.snapshot?.lastEntry ?? 0) + 1)
    for (const entry of entries) this.#remember(entry)
  }

  #remember(entry: Entry): void {
    this.#entries.set(entry.number, entry)
    this.bytes += entry.bytes
    this.#nextNumber = Math.max(this.#nextNumber, entry.number + 1)
  }

  async #cleanUp(entries: Entry[], snapshot: SnapshotInfo | null): Promise<void> {
    // Another server can reuse a number after we delete it. Asking for the exact
    // version makes sure that we never delete a change we have not seen.
    const batch = this.#ref.firestore.batch()
    for (const { number, writtenAt } of entries) {
      batch.delete(this.#updates.doc(entryName(number)), { lastUpdateTime: writtenAt })
    }
    for (let index = 0; index < (snapshot?.pieces ?? 0); index += 1) {
      batch.delete(this.#snapshots.doc(pieceName(snapshot!.id, index)))
    }
    // Pieces of a snapshot that was never finished, because its server died.
    const abandoned = this.#snapshots.where('createdAt', '<', Timestamp.fromMillis(Date.now() - DAY_MS))
    try {
      for (const piece of (await abandoned.select().get()).docs) {
        if (!this.#snapshot || !piece.id.startsWith(this.#snapshot.id)) batch.delete(piece.ref)
      }
      await batch.commit()
    } catch (error) {
      // They are harmless: applying a change twice has no effect.
      console.warn(`leftovers of ${this.#ref.path} were not removed:`, error)
    }
  }
}
