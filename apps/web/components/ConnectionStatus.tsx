import { CloseCode } from '@minutely/protocol'
import type { SyncState } from '@minutely/sync-client'
import Link from 'next/link'
import type { ReactNode } from 'react'
import type { Messages } from '../lib/messages'
import { useAccount } from './AccountContext'
import { SignInButton } from './AccountControls'
import { useMessages } from './LocaleContext'

type Label = keyof Messages['status']

function labelFor({ status, saved, access }: SyncState): Label {
  if (status !== 'online') return status
  if (access?.role === 'view') return 'viewing'
  return saved ? 'saved' : 'saving'
}

/** Changes with every pause in typing, so screen readers are not told about it. */
export function ConnectionStatus({ sync }: { sync: SyncState | null }) {
  const t = useMessages()
  const label = sync ? labelFor(sync) : 'connecting'
  return (
    <p className="status" data-status={label}>
      {t.status[label]}
    </p>
  )
}

/** Explains a problem and what happens next. Shows nothing while all is well. */
export function ConnectionNotice(props: { sync: SyncState | null; isDiscarded: boolean }) {
  // The region is always there, because screen readers only announce changes inside one.
  return (
    <div role="status">
      <Notice {...props} />
    </div>
  )
}

function Notice({ sync, isDiscarded }: { sync: SyncState | null; isDiscarded: boolean }) {
  const t = useMessages()
  const { account } = useAccount()
  if (sync?.status === 'offline') return <p className="notice">{sync.loaded ? t.offlineNote : t.unreachable}</p>
  if (sync?.status !== 'refused') return isDiscarded ? <p className="notice">{t.discarded}</p> : null

  const reload = (
    <button type="button" className="button" onClick={() => location.reload()}>
      {t.reload}
    </button>
  )
  const home = (
    <Link href="/" className="button">
      {t.toHome}
    </Link>
  )
  const show = (text: string, action: ReactNode) => (
    <div className="notice">
      <p>{text}</p>
      {action}
    </div>
  )
  switch (sync.closeCode) {
    case CloseCode.NotFound:
      return show(t.noTranscript, home)
    case CloseCode.NoAccess:
      return show(t.noAccess, account?.isGuest ? <SignInButton /> : home)
    case CloseCode.OutdatedClient:
      return show(t.outdated, reload)
    case CloseCode.MessageTooBig:
      return show(t.tooLarge, reload)
    default:
      return show(t.refused, reload)
  }
}
