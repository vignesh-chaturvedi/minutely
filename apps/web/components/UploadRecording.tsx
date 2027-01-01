'use client'

import { MAX_RECORDING_BYTES } from '@minutely/protocol'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { RequestError, uploadRecording } from '../lib/api'
import type { Messages } from '../lib/messages'
import { useAccount } from './AccountContext'
import { useMessages } from './LocaleContext'

type Problem = 'uploadFailed' | 'uploadTooLarge' | 'uploadUnsupported' | 'uploadUnavailable'

type State =
  | { step: 'idle'; problem: Problem | null }
  | { step: 'uploading'; name: string; share: number; controller: AbortController }

const IDLE: State = { step: 'idle', problem: null }

function problemOf(error: unknown): Problem {
  const status = error instanceof RequestError ? error.status : null
  if (status === 501) return 'uploadUnavailable'
  if (status === 413) return 'uploadTooLarge'
  return status === 415 ? 'uploadUnsupported' : 'uploadFailed'
}

/** Uploads a recording and opens the transcript that it becomes. */
export function UploadRecording() {
  const t: Messages = useMessages()
  const router = useRouter()
  const { config, account } = useAccount()
  const input = useRef<HTMLInputElement>(null)
  const [state, setState] = useState<State>(IDLE)
  const controller = state.step === 'uploading' ? state.controller : null

  useEffect(() => {
    if (!controller) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => {
      window.removeEventListener('beforeunload', warn)
      controller.abort()
    }
  }, [controller])

  async function upload(file: File) {
    if (!account) return
    if (!/^(audio|video)\//.test(file.type)) return setState({ step: 'idle', problem: 'uploadUnsupported' })
    if (file.size > MAX_RECORDING_BYTES) return setState({ step: 'idle', problem: 'uploadTooLarge' })
    const controller = new AbortController()
    const { signal } = controller
    setState({ step: 'uploading', name: file.name, share: 0, controller })
    try {
      const onProgress = (share: number) => setState({ step: 'uploading', name: file.name, share, controller })
      const id = await uploadRecording(config, account, file, { onProgress, signal })
      if (!signal.aborted) router.push(`/t/${id}`)
    } catch (error) {
      if (!signal.aborted) setState({ step: 'idle', problem: problemOf(error) })
    }
  }

  if (state.step === 'uploading') {
    const percent = Math.round(state.share * 100)
    return (
      <div className="upload">
        <label htmlFor="upload-progress">{t.uploading(state.name)}</label>
        <div className="upload-progress">
          <progress id="upload-progress" value={state.share} />
          <span>{percent}%</span>
          <button
            type="button"
            className="button button-quiet"
            onClick={() => {
              state.controller.abort()
              setState(IDLE)
            }}
          >
            {t.cancel}
          </button>
        </div>
      </div>
    )
  }
  return (
    <div className="upload">
      <input
        ref={input}
        type="file"
        accept="audio/*,video/*"
        hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          // The same file can be chosen again after a problem.
          event.currentTarget.value = ''
          if (file) void upload(file)
        }}
      />
      <button type="button" className="button" disabled={!account} onClick={() => input.current?.click()}>
        {t.upload}
      </button>
      {state.problem && <p role="alert">{t[state.problem]}</p>}
      <p className="hint">{t.uploadNote}</p>
    </div>
  )
}
