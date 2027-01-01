'use client'

import type { SyncState } from '@minutely/sync-client'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { useRecording } from '../lib/recording'
import { useHasContent, useSession, useSyncState, useTitle, type Session } from '../lib/session'
import { useAccount } from './AccountContext'
import { ConnectionNotice, ConnectionStatus } from './ConnectionStatus'
import { useMessages } from './LocaleContext'
import { LocaleSwitch } from './LocaleSwitch'
import { NameField, Participants } from './Participants'
import { RecordingProgress } from './RecordingProgress'
import { ShareMenu } from './ShareMenu'
import { TranscriptEditor } from './TranscriptEditor'

export function TranscriptPage({ id }: { id: string }) {
  const { config, account } = useAccount()
  const { session, isDiscarded } = useSession(config.syncUrl, id, account)
  if (!session) {
    return (
      <Frame sync={null} isDiscarded={isDiscarded}>
        <Skeleton />
      </Frame>
    )
  }
  return <OpenTranscript id={id} session={session} isDiscarded={isDiscarded} />
}

function OpenTranscript({ id, session, isDiscarded }: { id: string; session: Session; isDiscarded: boolean }) {
  const t = useMessages()
  const { config, account } = useAccount()
  const sync = useSyncState(session)
  const title = useTitle(session)
  const hasContent = useHasContent(session)
  const { access, status } = sync
  const recording = useRecording(config, account, id, access !== null && status !== 'refused')

  if (!hasContent) {
    return (
      <Frame sync={sync} isDiscarded={isDiscarded}>
        {status !== 'refused' &&
          (recording.info && recording.info.status !== 'ready' ? (
            <RecordingProgress info={recording.info} onRetry={access?.role === 'owner' ? recording.retry : null} />
          ) : (
            <Skeleton />
          ))}
      </Frame>
    )
  }
  // A copy from this browser shows at once, but only the server knows if we may still edit it.
  const isEditable = access !== null && access.role !== 'view' && status !== 'refused'
  return (
    <Frame
      sync={sync}
      isDiscarded={isDiscarded}
      controls={
        <>
          <Participants session={session} />
          <NameField session={session} />
          {access?.role === 'owner' && <ShareMenu id={id} linkRole={access.linkRole} />}
        </>
      }
    >
      <h1 lang="ja">{title ?? t.untitled}</h1>
      <TranscriptEditor session={session} editable={isEditable} recording={recording} />
    </Frame>
  )
}

interface FrameProps {
  sync: SyncState | null
  isDiscarded: boolean
  controls?: ReactNode
  children: ReactNode
}

function Frame({ sync, isDiscarded, controls, children }: FrameProps) {
  const t = useMessages()
  return (
    <>
      <header className="top-bar">
        <Link href="/" className="wordmark" aria-label={t.home}>
          Minutely
        </Link>
        <ConnectionStatus sync={sync} />
        <div className="top-bar-end">
          {controls}
          <LocaleSwitch />
        </div>
      </header>
      <ConnectionNotice sync={sync} isDiscarded={isDiscarded} />
      <main className="page">{children}</main>
    </>
  )
}

function Skeleton() {
  const t = useMessages()
  return (
    <div aria-busy>
      <p className="visually-hidden">{t.loading}</p>
      <div className="skeleton" aria-hidden>
        <span />
        <span />
        <span />
        <span />
      </div>
    </div>
  )
}
