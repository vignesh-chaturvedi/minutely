'use client'

import { formatTime } from '@minutely/transcript/document'
import type { Editor } from '@tiptap/core'
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react'
import { CurrentWord } from '../lib/current-word'
import type { Playback } from '../lib/recording'
import { useMessages } from './LocaleContext'

const SPEEDS = [0.75, 1, 1.25, 1.5, 2]
const SKIP_SECONDS = 5

/** What other parts of the page can ask the player to do. */
export interface PlayerHandle {
  playFrom(ms: number): void
}

interface PlayerProps {
  ref: Ref<PlayerHandle>
  editor: Editor
  playback: Playback
  renew(): Promise<void>
}

/** Plays the recording, and keeps it together with the text in both directions. */
export function Player({ ref, editor, playback: { audioUrl, times }, renew }: PlayerProps) {
  const t = useMessages()
  const audio = useRef<HTMLAudioElement>(null)
  const [word] = useState(() => new CurrentWord(editor, times))
  const [isPlaying, setPlaying] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const [duration, setDuration] = useState(0)
  const [speed, setSpeed] = useState(1)
  const [hasFailed, setFailed] = useState(false)
  /** Where to go on once a new link has loaded. */
  const resumeAt = useRef<{ seconds: number; isPlaying: boolean } | null>(null)

  const play = useCallback(() => {
    // Rejected when the file cannot be loaded, which the error event handles too.
    audio.current?.play().catch(() => {})
  }, [])

  const seek = useCallback((next: number) => {
    const element = audio.current
    if (!element) return
    element.currentTime = Math.max(0, Math.min(next, Number.isFinite(element.duration) ? element.duration : next))
    setSeconds(element.currentTime)
  }, [])

  const toggle = () => (audio.current?.paused ? play() : audio.current?.pause())
  const skip = (by: number) => seek((audio.current?.currentTime ?? 0) + by)

  useImperativeHandle(ref, () => ({
    playFrom(ms) {
      seek(ms / 1_000)
      play()
    },
  }))

  // While it plays, look for the current word once per frame. Nothing renders here.
  useEffect(() => {
    if (!isPlaying) return
    let frame = requestAnimationFrame(function follow() {
      word.show((audio.current?.currentTime ?? 0) * 1_000, { follow: true })
      frame = requestAnimationFrame(follow)
    })
    return () => cancelAnimationFrame(frame)
  }, [word, isPlaying])

  useEffect(() => {
    const refresh = () => word.refresh()
    editor.on('transaction', refresh)
    return () => {
      editor.off('transaction', refresh)
      word.clear()
    }
  }, [editor, word])

  // A click moves the recording to that word. If it is playing, it goes on from there.
  const onClick = useEffectEvent(({ clientX, clientY, target }: MouseEvent) => {
    const isOnText = target instanceof Element && target.closest('.segment-text, h2')
    if (!isOnText || !editor.state.selection.empty) return
    const ms = word.timeAtPoint(clientX, clientY)
    if (ms !== null) seek(ms / 1_000)
  })

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const { altKey, ctrlKey, metaKey, shiftKey, isComposing, code } = event
    // By the place of the key, because Option changes the letter on a Mac.
    const action = { KeyJ: () => skip(-SKIP_SECONDS), KeyK: toggle, KeyL: () => skip(SKIP_SECONDS) }[code]
    if (!action || !altKey || ctrlKey || metaKey || shiftKey || isComposing) return
    event.preventDefault()
    if (code !== 'KeyK' || !event.repeat) action()
  })

  useEffect(() => {
    const text = editor.view.dom
    text.addEventListener('click', onClick)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      text.removeEventListener('click', onClick)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [editor])

  function loadAgain() {
    resumeAt.current ??= { seconds, isPlaying }
    renew().catch(() => setFailed(true))
  }

  /** The link has probably expired, so this tries a new one before it gives up. */
  function onError() {
    if (resumeAt.current) setFailed(true)
    else loadAgain()
  }

  function onLoaded(element: HTMLAudioElement) {
    setDuration(element.duration)
    element.playbackRate = speed
    setFailed(false)
    const resume = resumeAt.current
    resumeAt.current = null
    if (!resume) return
    seek(resume.seconds)
    if (resume.isPlaying) play()
  }

  return (
    <section className="player" aria-label={t.player}>
      <audio
        ref={audio}
        src={audioUrl}
        preload="metadata"
        onLoadedMetadata={(event) => onLoaded(event.currentTarget)}
        onTimeUpdate={(event) => setSeconds(event.currentTarget.currentTime)}
        onSeeked={(event) => word.show(event.currentTarget.currentTime * 1_000, { follow: false })}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onError={onError}
      />
      {hasFailed && (
        <p role="alert" className="player-problem">
          {t.audioFailed}
          <button type="button" className="button button-quiet" onClick={loadAgain}>
            {t.tryAgain}
          </button>
        </p>
      )}
      <div className="player-buttons">
        <PlayerButton label={t.back} shortcut="J" onClick={() => skip(-SKIP_SECONDS)}>
          <SkipIcon />
        </PlayerButton>
        <PlayerButton label={isPlaying ? t.pause : t.play} shortcut="K" onClick={toggle} isMain>
          <svg viewBox="0 0 24 24" aria-hidden>
            {isPlaying ? <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" /> : <path d="M8 4.5v15l12-7.5z" />}
          </svg>
        </PlayerButton>
        <PlayerButton label={t.forward} shortcut="L" onClick={() => skip(SKIP_SECONDS)}>
          <SkipIcon isForward />
        </PlayerButton>
      </div>
      <time>{formatTime(seconds * 1_000)}</time>
      <input
        type="range"
        min={0}
        max={duration || 1}
        step={0.1}
        value={Math.min(seconds, duration || 1)}
        disabled={duration === 0}
        aria-label={t.position}
        aria-valuetext={formatTime(seconds * 1_000)}
        onChange={(event) => seek(event.currentTarget.valueAsNumber)}
      />
      <time>{formatTime(duration * 1_000)}</time>
      <select
        aria-label={t.speed}
        value={speed}
        onChange={(event) => {
          const next = Number(event.currentTarget.value)
          setSpeed(next)
          if (audio.current) audio.current.playbackRate = next
        }}
      >
        {SPEEDS.map((each) => (
          <option key={each} value={each}>
            {each}×
          </option>
        ))}
      </select>
    </section>
  )
}

interface PlayerButtonProps {
  label: string
  shortcut: string
  onClick: () => void
  isMain?: boolean
  children: ReactNode
}

function PlayerButton({ label, shortcut, onClick, isMain = false, children }: PlayerButtonProps) {
  return (
    <button
      type="button"
      className={isMain ? 'player-button player-button-main' : 'player-button'}
      aria-label={label}
      aria-keyshortcuts={`Alt+${shortcut}`}
      title={`${label} (${navigator.platform.startsWith('Mac') ? '⌥' : 'Alt+'}${shortcut})`}
      // The caret stays in the text, so typing can go on.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

function SkipIcon({ isForward = false }: { isForward?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden>
      <g transform={isForward ? 'translate(24 0) scale(-1 1)' : undefined}>
        <path d="M5.5 9.5A7.5 7.5 0 1 1 4.5 13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        <path d="M4 4.5v6h6z" />
      </g>
      <text x="12" y="16" textAnchor="middle" fontSize="8" fontWeight="700">
        5
      </text>
    </svg>
  )
}
