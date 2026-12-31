import { formatTime, type Speaker } from '@minutely/transcript/document'
import type { SegmentAttributes } from '@minutely/transcript/schema'
import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react'
import { createContext, useContext } from 'react'
import { useMessages } from './LocaleContext'

export const SpeakersContext = createContext<Record<string, Speaker | undefined>>({})

/** One paragraph, with who said it and when. */
export function SegmentView({ node }: ReactNodeViewProps) {
  const t = useMessages()
  const speakers = useContext(SpeakersContext)
  const { speakerId, startMs } = node.attrs as SegmentAttributes
  const speaker = speakerId === null ? undefined : speakers[speakerId]

  return (
    <NodeViewWrapper className="segment">
      <div className="segment-label" contentEditable={false}>
        <span className="speaker">{speaker?.name ?? t.unknownSpeaker}</span>
        {startMs !== null && <time>{formatTime(startMs)}</time>}
      </div>
      <NodeViewContent className="segment-text" />
    </NodeViewWrapper>
  )
}
