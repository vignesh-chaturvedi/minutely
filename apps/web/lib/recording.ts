import type { RecordingInfo } from '@minutely/protocol'
import { WordTimes } from '@minutely/transcript/timing'
import { useCallback, useEffect, useState } from 'react'
import { getRecording, getTimings, RequestError, retryRecording } from './api'
import type { Account } from './account'
import type { ClientConfig } from './config'

/** How often to ask while the recording is being transcribed, or while the server does not answer. */
const CHECK_INTERVAL_MS = 3_000

/** A recording that can be played, and the times of its words. */
export interface Playback {
  audioUrl: string
  times: WordTimes
}

export interface RecordingState {
  /** Null until the server has answered, and for transcripts without a recording. */
  info: RecordingInfo | null
  playback: Playback | null
  retry(): Promise<void>
  /** Gets a new link to the audio, because each one only works for a few hours. */
  renew(): Promise<void>
}

/**
 * Follows the recording of a transcript until it can be played. It starts once the server
 * has let this person in, so nobody asks for a recording that they may not hear.
 */
export function useRecording(
  config: ClientConfig,
  account: Account | null,
  id: string,
  hasAccess: boolean,
): RecordingState {
  const [info, setInfo] = useState<RecordingInfo | null>(null)
  const [times, setTimes] = useState<WordTimes | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!account || !hasAccess) return
    let isCurrent = true
    let timer: ReturnType<typeof setTimeout> | undefined
    async function check(account: Account) {
      let isDone = false
      try {
        const recording = await getRecording(config, account, id)
        const loaded = recording?.status === 'ready' ? new WordTimes(await getTimings(config, account, id)) : null
        if (!isCurrent) return
        setInfo(recording)
        setTimes(loaded)
        isDone = recording?.status !== 'transcribing'
      } catch (error) {
        // The connection status already tells when the server does not answer. But if it
        // says no, asking again would not help.
        isDone = error instanceof RequestError && error.status < 500
      }
      if (isCurrent && !isDone) timer = setTimeout(() => void check(account), CHECK_INTERVAL_MS)
    }
    void check(account)
    return () => {
      isCurrent = false
      clearTimeout(timer)
    }
  }, [config, account, id, hasAccess, attempt])

  const retry = useCallback(async () => {
    if (!account) return
    await retryRecording(config, account, id)
    setAttempt((count) => count + 1)
  }, [config, account, id])

  const renew = useCallback(async () => {
    const recording = account && (await getRecording(config, account, id))
    if (!recording?.audioUrl) return
    // The part after # is not sent. It makes the browser load the same address again.
    setInfo({ ...recording, audioUrl: `${recording.audioUrl}#${Date.now()}` })
  }, [config, account, id])

  return { info, playback: info?.audioUrl && times ? { audioUrl: info.audioUrl, times } : null, retry, renew }
}
