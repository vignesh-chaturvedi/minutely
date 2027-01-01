'use client'

import { TRANSCRIPT_FIELD } from '@minutely/transcript/document'
import { Segment, transcriptExtensions } from '@minutely/transcript/schema'
import { Collaboration } from '@tiptap/extension-collaboration'
import { CollaborationCaret } from '@tiptap/extension-collaboration-caret'
import { EditorContent, ReactNodeViewRenderer, useEditor } from '@tiptap/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CompositionGate } from '../lib/composition-gate'
import { KeepPlace } from '../lib/keep-place'
import type { RecordingState } from '../lib/recording'
import { useSharedSpeakers, type Session } from '../lib/session'
import { loadUser } from '../lib/user'
import { useAccount } from './AccountContext'
import { useMessages } from './LocaleContext'
import { Player, type PlayerHandle } from './Player'
import { SegmentContext, SegmentView } from './SegmentView'
import { SpeakerMenu, type SpeakerTarget } from './SpeakerMenu'

const SegmentWithLabel = Segment.extend({
  addNodeView: () => ReactNodeViewRenderer(SegmentView),
})

interface TranscriptEditorProps {
  session: Session
  editable: boolean
  recording: RecordingState
}

export function TranscriptEditor({ session, editable, recording: { playback, renew } }: TranscriptEditorProps) {
  const t = useMessages()
  const speakers = useSharedSpeakers(session)
  const [speakerTarget, setSpeakerTarget] = useState<SpeakerTarget | null>(null)
  const player = useRef<PlayerHandle>(null)
  const playFrom = useCallback((ms: number) => player.current?.playFrom(ms), [])
  const hasRecording = playback !== null
  const segments = useMemo(
    () => ({
      speakers,
      openSpeakerMenu: editable ? setSpeakerTarget : null,
      playFrom: hasRecording ? playFrom : null,
    }),
    [speakers, editable, hasRecording, playFrom],
  )
  const { config } = useAccount()
  const [extensions] = useState(() => [
    ...transcriptExtensions,
    SegmentWithLabel,
    Collaboration.configure({ document: session.doc, field: TRANSCRIPT_FIELD }),
    CollaborationCaret.configure({ provider: session.provider, user: loadUser() }),
    KeepPlace,
    ...(config.compositionGate ? [CompositionGate.configure({ provider: session.provider })] : []),
  ])
  const editor = useEditor({
    // This component only ever renders in the browser.
    immediatelyRender: true,
    editable,
    extensions,
    editorProps: { attributes: { class: 'transcript', lang: 'ja', 'aria-label': t.editor } },
  })

  useEffect(() => {
    editor.setEditable(editable, false)
  }, [editor, editable])

  return (
    <SegmentContext value={segments}>
      <EditorContent editor={editor} />
      {speakerTarget && (
        <SpeakerMenu
          doc={session.doc}
          speakers={speakers}
          target={speakerTarget}
          onClose={() => setSpeakerTarget(null)}
        />
      )}
      {playback && <Player ref={player} editor={editor} playback={playback} renew={renew} />}
    </SegmentContext>
  )
}
