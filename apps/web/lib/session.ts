import { CloseCode } from '@minutely/protocol'
import { SyncProvider, type SyncState } from '@minutely/sync-client'
import {
  META_FIELD,
  shareEmptyBlocks,
  SPEAKERS_FIELD,
  TRANSCRIPT_FIELD,
  type Speaker,
} from '@minutely/transcript/document'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { IndexeddbPersistence } from 'y-indexeddb'
import type { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import type { Account } from './account'
import { loadUser, type User } from './user'

/** Longer than this, and the page starts without its offline copy. */
const COPY_TIMEOUT_MS = 2_000

/** One open transcript in this browser tab. */
export interface Session {
  doc: Y.Doc
  provider: SyncProvider
  /** Whether there is something to show, from this browser or from the server. */
  hasContent(): boolean
  subscribe(listener: () => void): () => void
  /** Whether there are edits from this tab that the server has not confirmed. */
  hasUnsavedEdits(): boolean
  close(): void
}

export interface SessionOptions {
  syncUrl: string
  room: string
  account: Account
  /**
   * Whether to keep a copy in this browser. Editors have one, so that nothing they
   * typed without a connection is lost. Viewers have none: the server never takes
   * edits from them, so a copy with edits in it would be wrong for good.
   */
  keepCopy: boolean
}

export function openSession({ syncUrl, room, account, keepCopy }: SessionOptions): Session {
  const doc = new Y.Doc()
  shareEmptyBlocks(doc)
  const provider = new SyncProvider({ url: syncUrl, room, doc, getToken: account.getToken })
  provider.awareness.setLocalStateField('user', loadUser())

  // Named after the account too, because a browser can have more than one user.
  const copy = keepCopy ? new IndexeddbPersistence(`minutely/${account.uid}/${room}`, doc) : null
  const listeners = new Set<() => void>()
  let isClosed = false
  let hasCopy = false
  let isEdited = false

  doc.on('update', (_update: Uint8Array, origin: unknown) => {
    if (origin !== provider && origin !== copy) isEdited = true
  })
  provider.subscribe(() => {
    const { saved, access, closeCode } = provider.getState()
    if (saved) isEdited = false
    // Someone who may no longer edit, or even read, should not keep a copy either.
    if (access?.role === 'view' || closeCode === CloseCode.NoAccess) void copy?.clearData()
  })

  // The copy comes first. The server then only sends what is new since the last visit.
  const timeout = new Promise((resolve) => setTimeout(resolve, COPY_TIMEOUT_MS))
  void Promise.race([copy?.whenSynced, timeout]).then(() => {
    if (isClosed) return
    hasCopy = doc.getXmlFragment(TRANSCRIPT_FIELD).length > 0
    provider.connect()
    for (const listener of listeners) listener()
  })

  return {
    doc,
    provider,
    hasContent: () => hasCopy || provider.getState().loaded,
    subscribe(listener) {
      listeners.add(listener)
      const stop = provider.subscribe(listener)
      return () => {
        listeners.delete(listener)
        stop()
      }
    },
    hasUnsavedEdits: () => isEdited,
    close() {
      isClosed = true
      provider.destroy()
      doc.destroy()
    },
  }
}

export interface OpenSession {
  session: Session | null
  /** Whether edits were thrown away because the owner made the link view-only. */
  isDiscarded: boolean
}

/** Opens a transcript, and opens it again when we become a viewer or stop being one. */
export function useSession(syncUrl: string, room: string, account: Account | null): OpenSession {
  const [session, setSession] = useState<Session | null>(null)
  const [keepCopy, setKeepCopy] = useState(true)
  const [isDiscarded, setDiscarded] = useState(false)

  useEffect(() => {
    if (!account) return
    const opened = openSession({ syncUrl, room, account, keepCopy })
    const stop = opened.provider.subscribe(() => {
      const { access } = opened.provider.getState()
      const mayEdit = access && access.role !== 'view'
      if (mayEdit === null || mayEdit === keepCopy) return
      setDiscarded(opened.hasUnsavedEdits())
      setKeepCopy(mayEdit)
    })
    // The connection exists only in the browser, so it cannot be part of the first render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSession(opened)
    return () => {
      stop()
      opened.close()
      setSession(null)
    }
  }, [syncUrl, room, account, keepCopy])

  return { session, isDiscarded }
}

export function useSyncState({ provider }: Session): SyncState {
  return useSyncExternalStore(provider.subscribe, provider.getState)
}

export const useHasContent = ({ subscribe, hasContent }: Session): boolean =>
  useSyncExternalStore(subscribe, hasContent)

export interface Participant extends User {
  id: number
  isSelf: boolean
}

function describeParticipants(awareness: Awareness): string {
  const people: Participant[] = []
  for (const [id, state] of awareness.getStates()) {
    const user = state.user as Partial<User> | undefined
    if (typeof user?.name !== 'string' || typeof user.color !== 'string') continue
    people.push({ id, name: user.name, color: user.color, isSelf: id === awareness.clientID })
  }
  people.sort((a, b) => Number(b.isSelf) - Number(a.isSelf) || a.id - b.id)
  return JSON.stringify(people)
}

/** Everyone here, you first. Compared as text, so moving a caret does not re-render the list. */
export function useParticipants({ provider: { awareness } }: Session): Participant[] {
  const json = useSyncExternalStore(
    (onChange) => {
      awareness.on('change', onChange)
      return () => awareness.off('change', onChange)
    },
    () => describeParticipants(awareness),
  )
  return useMemo(() => JSON.parse(json) as Participant[], [json])
}

function useSharedMap<T>(map: Y.Map<T>): Record<string, T | undefined> {
  const json = useSyncExternalStore(
    (onChange) => {
      map.observeDeep(onChange)
      return () => map.unobserveDeep(onChange)
    },
    () => JSON.stringify(map),
  )
  return useMemo(() => JSON.parse(json) as Record<string, T | undefined>, [json])
}

export const useTitle = ({ doc }: Session) => useSharedMap(doc.getMap<string>(META_FIELD)).title
export const useSharedSpeakers = ({ doc }: Session) => useSharedMap(doc.getMap<Speaker>(SPEAKERS_FIELD))
