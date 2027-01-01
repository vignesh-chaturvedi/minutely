'use client'

import { addSpeaker, MAX_SPEAKER_NAME_LENGTH, renameSpeaker, type Speaker } from '@minutely/transcript/document'
import { useEffect, useRef } from 'react'
import type * as Y from 'yjs'
import { useMessages } from './LocaleContext'

/** A paragraph whose speaker label was clicked. */
export interface SpeakerTarget {
  button: HTMLElement
  speakerId: string | null
  assign(speakerId: string): void
}

interface SpeakerMenuProps {
  doc: Y.Doc
  speakers: Record<string, Speaker | undefined>
  target: SpeakerTarget
  onClose(): void
}

/** Renames a speaker everywhere, or gives one paragraph to another speaker. */
export function SpeakerMenu({ doc, speakers, target, onClose }: SpeakerMenuProps) {
  const t = useMessages()
  const menu = useRef<HTMLDivElement>(null)
  const { button, speakerId, assign } = target
  const current = speakerId === null ? undefined : speakers[speakerId]

  useEffect(() => {
    const element = menu.current!
    const { left, bottom } = button.getBoundingClientRect()
    element.showPopover()
    // It scrolls with the page, and stays inside the window on a narrow screen.
    element.style.left = `${Math.max(8, Math.min(left, window.innerWidth - element.offsetWidth - 8)) + window.scrollX}px`
    element.style.top = `${bottom + window.scrollY + 4}px`
    element.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true })
  }, [button])

  function choose(id: string) {
    assign(id)
    menu.current?.hidePopover()
  }

  return (
    <div
      ref={menu}
      popover="auto"
      role="dialog"
      aria-label={t.speakerMenu}
      className="speaker-menu"
      onToggle={({ newState }) => {
        if (newState === 'closed') onClose()
      }}
    >
      {speakerId !== null && (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            renameSpeaker(doc, speakerId, String(new FormData(event.currentTarget).get('name')))
            menu.current?.hidePopover()
          }}
        >
          <label htmlFor="speaker-name">{t.speakerName}</label>
          <div className="speaker-rename">
            <input
              id="speaker-name"
              name="name"
              lang="ja"
              defaultValue={current?.name}
              maxLength={MAX_SPEAKER_NAME_LENGTH}
              autoComplete="off"
              required
            />
            <button className="button button-quiet">{t.rename}</button>
          </div>
          <p className="hint">{t.renameNote}</p>
        </form>
      )}
      <p id="assign-speaker">{t.assign}</p>
      <ul aria-labelledby="assign-speaker">
        {Object.entries(speakers).map(([id, speaker]) => (
          <li key={id}>
            <button type="button" lang="ja" aria-pressed={id === speakerId} onClick={() => choose(id)}>
              {speaker?.name}
            </button>
          </li>
        ))}
        <li>
          <button
            type="button"
            onClick={() => choose(addSpeaker(doc, `${t.newSpeaker} ${Object.keys(speakers).length + 1}`))}
          >
            + {t.newSpeaker}
          </button>
        </li>
      </ul>
    </div>
  )
}
