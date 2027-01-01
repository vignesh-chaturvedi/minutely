'use client'

import { TRANSCRIPT_FIELD } from '@minutely/transcript/document'
import { Segment, transcriptExtensions } from '@minutely/transcript/schema'
import { Collaboration } from '@tiptap/extension-collaboration'
import { CollaborationCaret } from '@tiptap/extension-collaboration-caret'
import { EditorContent, useEditor } from '@tiptap/react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CompositionGate } from '../lib/composition-gate'
import { KeepPlace } from '../lib/keep-place'
import type { RecordingState } from '../lib/recording'
import { SegmentViews, type SpeakerTarget } from '../lib/segment-views'
import { useSharedSpeakers, type Session } from '../lib/session'
import { loadUser } from '../lib/user'
import { useAccount } from './AccountContext'
import { useMessages } from './LocaleContext'
import { Player, type PlayerHandle } from './Player'
import { SpeakerMenu } from './SpeakerMenu'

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
  const labels = useMemo(
    () => ({
      messages: t,
      speakers,
      openSpeakerMenu: editable ? setSpeakerTarget : null,
      playFrom: hasRecording ? playFrom : null,
    }),
    [t, speakers, editable, hasRecording, playFrom],
  )
  const [segments] = useState(() => new SegmentViews())
  useLayoutEffect(() => segments.update(labels), [segments, labels])
  const { config } = useAccount()
  const [extensions] = useState(() => [
    ...transcriptExtensions,
    Segment.extend({ addNodeView: () => segments.create }),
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
    <>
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
    </>
  )
}
