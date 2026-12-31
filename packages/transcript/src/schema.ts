import { Extension, mergeAttributes, Node } from '@tiptap/core'
import type { Command } from '@tiptap/pm/state'
import {
  joinTranscriptBlockBackward,
  joinTranscriptBlockForward,
  splitTranscriptBlock,
} from './commands.ts'

export interface SegmentAttributes {
  segmentId: string | null
  speakerId: string | null
  startMs: number | null
  endMs: number | null
}

const TranscriptDocument = Node.create({
  name: 'doc',
  topNode: true,
  content: '(segment | section)+',
})

const Text = Node.create({ name: 'text' })

function numberFrom(element: HTMLElement, name: string): number | null {
  const value = element.getAttribute(name)
  return value === null ? null : Number(value)
}

/** One paragraph of speech. */
export const Segment = Node.create({
  name: 'segment',
  content: 'text*',
  marks: '',

  addAttributes() {
    return {
      segmentId: {
        default: null,
        parseHTML: (element) => element.getAttribute('data-segment-id'),
        renderHTML: ({ segmentId }) => (segmentId === null ? {} : { 'data-segment-id': segmentId }),
      },
      speakerId: {
        default: null,
        parseHTML: (element) => element.getAttribute('data-speaker-id'),
        renderHTML: ({ speakerId }) => (speakerId === null ? {} : { 'data-speaker-id': speakerId }),
      },
      startMs: {
        default: null,
        parseHTML: (element) => numberFrom(element, 'data-start-ms'),
        renderHTML: ({ startMs }) => (startMs === null ? {} : { 'data-start-ms': startMs }),
      },
      endMs: {
        default: null,
        parseHTML: (element) => numberFrom(element, 'data-end-ms'),
        renderHTML: ({ endMs }) => (endMs === null ? {} : { 'data-end-ms': endMs }),
      },
    }
  },

  parseHTML: () => [{ tag: 'p' }],
  renderHTML: ({ HTMLAttributes }) => ['p', mergeAttributes(HTMLAttributes), 0],
})

/** A heading that groups the segments below it. */
const Section = Node.create({
  name: 'section',
  content: 'text*',
  marks: '',
  parseHTML: () => [{ tag: 'h2' }],
  renderHTML: () => ['h2', 0],
})

const TranscriptKeys = Extension.create({
  name: 'transcriptKeys',
  // Before the editor's own Enter, Backspace and Delete.
  priority: 1000,
  addKeyboardShortcuts() {
    const run = (command: Command) => () => {
      const { view } = this.editor
      return command(view.state, view.dispatch, view)
    }
    return {
      Enter: run(splitTranscriptBlock),
      Backspace: run(joinTranscriptBlockBackward),
      Delete: run(joinTranscriptBlockForward),
    }
  },
})

/** Everything the editor needs apart from {@link Segment}, which the app extends with its own view. */
export const transcriptExtensions = [TranscriptDocument, Text, Section, TranscriptKeys]
