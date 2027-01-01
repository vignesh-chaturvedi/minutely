'use client'

import type { RecordingInfo } from '@minutely/protocol'
import { formatTime } from '@minutely/transcript/document'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { useMessages } from './LocaleContext'

interface RecordingProgressProps {
  info: RecordingInfo
  /** Only the owner can try again. */
  onRetry: (() => Promise<void>) | null
}

/** What to show in place of the text while there is none. */
export function RecordingProgress({ info, onRetry }: RecordingProgressProps) {
  const t = useMessages()
  const { title, status, problem, elapsedMs } = info
  return (
    <section className="recording-progress">
      <h1 lang="ja">{title}</h1>
      {status === 'failed' ? (
        <Failure text={t.problems[problem ?? 'service']} onRetry={problem === 'upload' ? null : onRetry} />
      ) : (
        <>
          <label htmlFor="transcribing">{t.transcribing}</label>
          {/* Without a value, because the services do not tell how far they are. */}
          <progress id="transcribing" />
          <Elapsed key={elapsedMs} startMs={elapsedMs} />
          <p className="hint">{t.transcribingNote}</p>
        </>
      )}
    </section>
  )
}

function Elapsed({ startMs }: { startMs: number }) {
  const t = useMessages()
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setSeconds((count) => count + 1), 1_000)
    return () => clearInterval(timer)
  }, [])
  return <p className="elapsed">{t.elapsed(formatTime(startMs + seconds * 1_000))}</p>
}

function Failure({ text, onRetry }: { text: string; onRetry: RecordingProgressProps['onRetry'] }) {
  const t = useMessages()
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle')
  return (
    <>
      <p role="alert">{text}</p>
      {state === 'failed' && <p role="alert">{t.retryFailed}</p>}
      <div className="actions">
        {onRetry && (
          <button
            type="button"
            className="button"
            disabled={state === 'busy'}
            onClick={() => {
              setState('busy')
              onRetry().catch(() => setState('failed'))
            }}
          >
            {t.tryAgain}
          </button>
        )}
        <Link href="/" className="button button-quiet">
          {t.toHome}
        </Link>
      </div>
    </>
  )
}
