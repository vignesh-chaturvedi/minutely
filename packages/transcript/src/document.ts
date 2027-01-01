import * as Y from 'yjs'

/** Names of the shared types inside the Yjs document. */
export const TRANSCRIPT_FIELD = 'transcript'
export const SPEAKERS_FIELD = 'speakers'
export const META_FIELD = 'meta'

export interface Speaker {
  name: string
}

export interface SegmentBlock {
  type: 'segment'
  /** The imported segment this text came from. Both halves of a split keep it. */
  segmentId: string
  speakerId: string
  startMs: number
  endMs: number
  text: string
}

export interface SectionBlock {
  type: 'section'
  title: string
}

export interface Transcript {
  title: string
  speakers: Record<string, Speaker>
  blocks: (SegmentBlock | SectionBlock)[]
}

function toElement(block: SegmentBlock | SectionBlock): Y.XmlElement {
  const element = new Y.XmlElement<Record<string, string | number>>(block.type)
  let text: string
  if (block.type === 'segment') {
    element.setAttribute('segmentId', block.segmentId)
    element.setAttribute('speakerId', block.speakerId)
    element.setAttribute('startMs', block.startMs)
    element.setAttribute('endMs', block.endMs)
    text = block.text
  } else {
    text = block.title
  }
  element.insert(0, [new Y.XmlText(text)])
  return element as Y.XmlElement
}

/**
 * Encodes an imported transcript as a Yjs update.
 *
 * The same transcript always gives the same bytes. If a server loses its memory
 * and imports a transcript again, clients that still hold the first copy merge
 * the two into one instead of seeing every paragraph twice.
 */
export function encodeTranscript(transcript: Transcript): Uint8Array {
  const doc = new Y.Doc()
  doc.clientID = 1
  doc.transact(() => {
    doc.getMap(META_FIELD).set('title', transcript.title)
    const speakers = doc.getMap<Speaker>(SPEAKERS_FIELD)
    for (const [id, speaker] of Object.entries(transcript.speakers)) speakers.set(id, speaker)
    doc.getXmlFragment(TRANSCRIPT_FIELD).insert(0, transcript.blocks.map(toElement))
  })
  const update = Y.encodeStateAsUpdate(doc)
  doc.destroy()
  return update
}

/**
 * Gives every paragraph that is added here a shared text right away, even an empty one.
 *
 * The Yjs binding of the editor waits until someone types. When two people start the same
 * empty paragraph, each then makes a text of their own, and both browsers try to join the
 * two at the same moment. That can leave letters in twice.
 */
export function shareEmptyBlocks(doc: Y.Doc): void {
  doc.getXmlFragment(TRANSCRIPT_FIELD).observe((event, { local }) => {
    if (!local) return
    for (const { content } of event.changes.added) {
      for (const block of content.getContent()) {
        if (block instanceof Y.XmlElement && block.length === 0) block.insert(0, [new Y.XmlText()])
      }
    }
  })
}

export const MAX_SPEAKER_NAME_LENGTH = 30

/** Changes the name of a speaker everywhere. An empty name changes nothing. */
export function renameSpeaker(doc: Y.Doc, id: string, name: string): void {
  const trimmed = name.trim().slice(0, MAX_SPEAKER_NAME_LENGTH)
  const speakers = doc.getMap<Speaker>(SPEAKERS_FIELD)
  if (trimmed && speakers.get(id)?.name !== trimmed) speakers.set(id, { name: trimmed })
}

/** Adds a speaker and returns their id. */
export function addSpeaker(doc: Y.Doc, name: string): string {
  // Two people can add one at the same time, so a number would not do.
  const id = `speaker-${crypto.randomUUID()}`
  renameSpeaker(doc, id, name)
  return id
}

/** Formats a position in the recording, such as 0:07, 12:30 or 1:02:03. */
export function formatTime(ms: number): string {
  const total = Math.floor(ms / 1000)
  const seconds = String(total % 60).padStart(2, '0')
  const minutes = Math.floor(total / 60) % 60
  const hours = Math.floor(total / 3600)
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`
    : `${minutes}:${seconds}`
}
