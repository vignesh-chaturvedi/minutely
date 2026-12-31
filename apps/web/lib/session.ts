import { SyncProvider } from '@minutely/sync-client'
import { META_FIELD, SPEAKERS_FIELD, type Speaker } from '@minutely/transcript/document'
import { useMemo, useSyncExternalStore } from 'react'
import type { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { loadUser, type User } from './user'

/** One open transcript in this browser tab. */
export interface Session {
  doc: Y.Doc
  provider: SyncProvider
  close(): void
}

export function openSession(syncUrl: string, room: string): Session {
  const doc = new Y.Doc()
  const provider = new SyncProvider({ url: syncUrl, room, doc })
  provider.awareness.setLocalStateField('user', loadUser())
  provider.connect()
  return {
    doc,
    provider,
    close() {
      provider.destroy()
      doc.destroy()
    },
  }
}

export function useSyncState({ provider }: Session) {
  return useSyncExternalStore(provider.subscribe, provider.getState)
}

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
