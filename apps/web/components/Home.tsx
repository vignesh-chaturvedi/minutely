'use client'

import type { TranscriptSummary } from '@minutely/protocol'
import { formatTime } from '@minutely/transcript/document'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { createTranscript, listTranscripts } from '../lib/api'
import { useAccount } from './AccountContext'
import { AccountControls } from './AccountControls'
import { useLocale, useMessages } from './LocaleContext'
import { LocaleSwitch } from './LocaleSwitch'
import { UploadRecording } from './UploadRecording'

export function Home() {
  const t = useMessages()
  const router = useRouter()
  const { config, account } = useAccount()
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle')

  async function create() {
    if (!account) return
    setState('busy')
    try {
      router.push(`/t/${await createTranscript(config, account)}`)
    } catch {
      setState('failed')
    }
  }

  return (
    <main className="home">
      <h1>Minutely</h1>
      <p className="tagline">{t.tagline}</p>
      <UploadRecording />
      <button type="button" className="button button-quiet" disabled={!account || state === 'busy'} onClick={create}>
        {t.createSample}
      </button>
      {state === 'failed' && <p role="alert">{t.createFailed}</p>}
      <p className="hint">{t.sampleNote}</p>
      <OwnTranscripts />
      <AccountControls />
      <LocaleSwitch />
    </main>
  )
}

function OwnTranscripts() {
  const t = useMessages()
  const locale = useLocale()
  const { config, account } = useAccount()
  const [transcripts, setTranscripts] = useState<TranscriptSummary[] | 'failed' | null>(null)

  useEffect(() => {
    if (!account) return
    let isCurrent = true
    listTranscripts(config, account).then(
      (list) => isCurrent && setTranscripts(list),
      () => isCurrent && setTranscripts('failed'),
    )
    return () => {
      isCurrent = false
    }
  }, [config, account])

  if (transcripts === 'failed') return <p role="alert">{t.listFailed}</p>
  // The button above already says how to start, so an empty list needs no words.
  if (!transcripts?.length) return null
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
  return (
    <section className="own-transcripts" aria-labelledby="own-transcripts">
      <h2 id="own-transcripts">{t.yourTranscripts}</h2>
      <ul>
        {transcripts.map(({ id, title, createdAt, recording }) => (
          <li key={id}>
            <Link href={`/t/${id}`}>
              <span lang="ja">{title}</span>
              {recording && (
                <small>
                  {recording.durationMs === null ? t.recordingStatus[recording.status] : formatTime(recording.durationMs)}
                </small>
              )}
              <time dateTime={createdAt}>{date.format(new Date(createdAt))}</time>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
