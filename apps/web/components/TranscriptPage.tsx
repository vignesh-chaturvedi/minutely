'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { openSession, useSyncState, useTitle, type Session } from '../lib/session'
import { ConnectionNotice, ConnectionStatus } from './ConnectionStatus'
import { useMessages } from './LocaleContext'
import { LocaleSwitch } from './LocaleSwitch'
import { NameField, Participants } from './Participants'
import { TranscriptEditor } from './TranscriptEditor'

export function TranscriptPage({ id, syncUrl }: { id: string; syncUrl: string }) {
  const [session, setSession] = useState<Session | null>(null)

  useEffect(() => {
    const opened = openSession(syncUrl, id)
    // The connection exists only in the browser, so it cannot be part of the first render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSession(opened)
    return () => opened.close()
  }, [id, syncUrl])

  return session ? <OpenTranscript session={session} /> : <LoadingTranscript />
}

function OpenTranscript({ session }: { session: Session }) {
  const t = useMessages()
  const sync = useSyncState(session)
  const title = useTitle(session)
  if (!sync.loaded) return <LoadingTranscript sync={sync} />

  return (
    <>
      <header className="top-bar">
        <HomeLink />
        <ConnectionStatus status={sync.status} />
        <div className="top-bar-end">
          <Participants session={session} />
          <NameField session={session} />
          <LocaleSwitch />
        </div>
      </header>
      <ConnectionNotice {...sync} />
      <main className="page">
        <h1 lang="ja">{title ?? t.untitled}</h1>
        <TranscriptEditor session={session} editable={sync.status !== 'refused'} />
      </main>
    </>
  )
}

function LoadingTranscript({ sync }: { sync?: ReturnType<typeof useSyncState> }) {
  const t = useMessages()
  return (
    <>
      <header className="top-bar">
        <HomeLink />
        <ConnectionStatus status={sync?.status ?? 'connecting'} />
        <div className="top-bar-end">
          <LocaleSwitch />
        </div>
      </header>
      {sync && <ConnectionNotice {...sync} />}
      <main className="page" aria-busy={sync?.status !== 'refused'}>
        <p className="visually-hidden">{t.loading}</p>
        <div className="skeleton" aria-hidden>
          <span />
          <span />
          <span />
          <span />
        </div>
      </main>
    </>
  )
}

function HomeLink() {
  const t = useMessages()
  return (
    <Link href="/" className="wordmark" aria-label={t.home}>
      Minutely
    </Link>
  )
}
