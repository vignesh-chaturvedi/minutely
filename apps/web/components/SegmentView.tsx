import { formatTime, type Speaker } from '@minutely/transcript/document'
import type { SegmentAttributes } from '@minutely/transcript/schema'
import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react'
import { createContext, useContext } from 'react'
import { useMessages } from './LocaleContext'
import type { SpeakerTarget } from './SpeakerMenu'

export interface SegmentContextValue {
  speakers: Record<string, Speaker | undefined>
  /** Null if the speakers cannot be changed. */
  openSpeakerMenu: ((target: SpeakerTarget) => void) | null
  /** Null if there is no recording. */
  playFrom: ((ms: number) => void) | null
}

export const SegmentContext = createContext<SegmentContextValue>({
  speakers: {},
  openSpeakerMenu: null,
  playFrom: null,
})

/** One paragraph, with who said it and when. */
export function SegmentView({ node, updateAttributes }: ReactNodeViewProps) {
  const t = useMessages()
  const { speakers, openSpeakerMenu, playFrom } = useContext(SegmentContext)
  const { speakerId, startMs } = node.attrs as SegmentAttributes
  const name = (speakerId === null ? undefined : speakers[speakerId]?.name) ?? t.unknownSpeaker
  const time = startMs === null ? null : formatTime(startMs)

  return (
    <NodeViewWrapper className="segment">
      <div className="segment-label" contentEditable={false}>
        {openSpeakerMenu ? (
          <button
            type="button"
            className="speaker"
            aria-label={t.changeSpeaker(name)}
            aria-haspopup="dialog"
            onClick={({ currentTarget: button }) =>
              openSpeakerMenu({ button, speakerId, assign: (next) => updateAttributes({ speakerId: next }) })
            }
          >
            {name}
          </button>
        ) : (
          <span className="speaker">{name}</span>
        )}
        {time !== null &&
          (playFrom ? (
            <button type="button" className="segment-time" aria-label={t.playFrom(time)} onClick={() => playFrom(startMs!)}>
              <time>{time}</time>
            </button>
          ) : (
            <time>{time}</time>
          ))}
      </div>
      <NodeViewContent className="segment-text" />
    </NodeViewWrapper>
  )
}
