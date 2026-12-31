'use client'

import { TRANSCRIPT_FIELD } from '@minutely/transcript/document'
import { Segment, transcriptExtensions } from '@minutely/transcript/schema'
import { Collaboration } from '@tiptap/extension-collaboration'
import { CollaborationCaret } from '@tiptap/extension-collaboration-caret'
import { EditorContent, ReactNodeViewRenderer, useEditor } from '@tiptap/react'
import { useEffect, useState } from 'react'
import { CompositionGate } from '../lib/composition-gate'
import { KeepPlace } from '../lib/keep-place'
import { useSharedSpeakers, type Session } from '../lib/session'
import { loadUser } from '../lib/user'
import { useAccount } from './AccountContext'
import { useMessages } from './LocaleContext'
import { SegmentView, SpeakersContext } from './SegmentView'

const SegmentWithLabel = Segment.extend({
  addNodeView: () => ReactNodeViewRenderer(SegmentView),
})

export function TranscriptEditor({ session, editable }: { session: Session; editable: boolean }) {
  const t = useMessages()
  const speakers = useSharedSpeakers(session)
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
    <SpeakersContext value={speakers}>
      <EditorContent editor={editor} />
    </SpeakersContext>
  )
}
