import { CloseCode } from '@minutely/protocol'
import type { SyncState } from '@minutely/sync-client'
import { useMessages } from './LocaleContext'

export function ConnectionStatus({ status }: Pick<SyncState, 'status'>) {
  const t = useMessages()
  return (
    <p className="status" role="status" data-status={status}>
      {t.status[status]}
    </p>
  )
}

/** Explains a problem and what happens next. Shows nothing while all is well. */
export function ConnectionNotice({ status, loaded, closeCode }: SyncState) {
  const t = useMessages()
  if (status === 'offline') return <p className="notice">{loaded ? t.offlineNote : t.unreachable}</p>
  if (status !== 'refused') return null

  const reason =
    closeCode === CloseCode.OutdatedClient
      ? t.outdated
      : closeCode === CloseCode.MessageTooBig
        ? t.tooLarge
        : t.refused
  return (
    <div className="notice" role="alert">
      <p>{reason}</p>
      <button type="button" className="button" onClick={() => location.reload()}>
        {t.reload}
      </button>
    </div>
  )
}
