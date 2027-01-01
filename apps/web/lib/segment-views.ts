import { formatTime, type Speaker } from '@minutely/transcript/document'
import type { SegmentAttributes } from '@minutely/transcript/schema'
import type { NodeViewRenderer } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { EditorView, NodeView } from '@tiptap/pm/view'
import type { Messages } from './messages'

/** A paragraph whose speaker label was clicked. */
export interface SpeakerTarget {
  button: HTMLElement
  speakerId: string | null
  assign(speakerId: string): void
}

/** What the labels of all paragraphs depend on. */
export interface LabelSettings {
  messages: Messages
  speakers: Record<string, Speaker | undefined>
  /** Null if the speakers cannot be changed. */
  openSpeakerMenu: ((target: SpeakerTarget) => void) | null
  /** Null if there is no recording. */
  playFrom: ((ms: number) => void) | null
}

/**
 * Draws the paragraphs, each with who said it and when.
 *
 * This is not React on purpose. TipTap draws React paragraphs as one portal each, and on every
 * key React then goes through all of them, which are more than a thousand in a long meeting.
 */
export class SegmentViews {
  readonly #views = new Set<SegmentView>()
  /** The labels stay empty until these are known. */
  #settings: LabelSettings | null = null

  /** Draws all labels, unless nothing has changed. */
  update(settings: LabelSettings): void {
    if (settings === this.#settings) return
    this.#settings = settings
    for (const view of this.#views) view.drawLabel()
  }

  /** For the editor, which calls this once for each paragraph. */
  readonly create: NodeViewRenderer = ({ node, view, getPos }) => {
    const segment = new SegmentView(node, view, getPos, () => this.#settings, () => this.#views.delete(segment))
    this.#views.add(segment)
    return segment
  }
}

class SegmentView implements NodeView {
  readonly dom = element('div', 'segment')
  readonly contentDOM = element('div', 'segment-text')
  readonly #label = element('div', 'segment-label')
  readonly #view: EditorView
  readonly #getPos: () => number | undefined
  readonly #getSettings: () => LabelSettings | null
  readonly #onDestroy: () => void
  #node: ProseMirrorNode

  constructor(
    node: ProseMirrorNode,
    view: EditorView,
    getPos: () => number | undefined,
    getSettings: () => LabelSettings | null,
    onDestroy: () => void,
  ) {
    this.#node = node
    this.#view = view
    this.#getPos = getPos
    this.#getSettings = getSettings
    this.#onDestroy = onDestroy
    this.#label.contentEditable = 'false'
    this.dom.append(this.#label, this.contentDOM)
    this.drawLabel()
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type !== this.#node.type) return false
    const isSameLabel = node.attrs.speakerId === this.#node.attrs.speakerId && node.attrs.startMs === this.#node.attrs.startMs
    this.#node = node
    if (!isSameLabel) this.drawLabel()
    return true
  }

  /** The label is ours, so the editor leaves clicks and changes in it alone. */
  stopEvent({ target }: Event): boolean {
    return this.#label.contains(target as Node)
  }

  ignoreMutation({ type, target }: { type: string; target: Node }): boolean {
    return type !== 'selection' && !this.contentDOM.contains(target)
  }

  destroy(): void {
    this.#onDestroy()
  }

  drawLabel(): void {
    const settings = this.#getSettings()
    if (!settings) return
    const { messages: t, speakers, openSpeakerMenu, playFrom } = settings
    const { speakerId, startMs } = this.#node.attrs as SegmentAttributes
    const name = (speakerId === null ? undefined : speakers[speakerId]?.name) ?? t.unknownSpeaker

    const speaker = openSpeakerMenu ? button('speaker', t.changeSpeaker(name)) : element('span', 'speaker')
    speaker.textContent = name
    if (openSpeakerMenu) {
      speaker.ariaHasPopup = 'dialog'
      speaker.onclick = () => openSpeakerMenu({ button: speaker, speakerId, assign: (next) => this.#assign(next) })
    }
    this.#label.replaceChildren(speaker)

    if (startMs === null) return
    const time = element('time')
    time.textContent = formatTime(startMs)
    if (!playFrom) return this.#label.append(time)
    const play = button('segment-time', t.playFrom(time.textContent))
    play.append(time)
    play.onclick = () => playFrom(startMs)
    this.#label.append(play)
  }

  #assign(speakerId: string): void {
    const position = this.#getPos()
    if (position === undefined) return
    this.#view.dispatch(this.#view.state.tr.setNodeAttribute(position, 'speakerId', speakerId))
  }
}

function element<Name extends keyof HTMLElementTagNameMap>(name: Name, className = ''): HTMLElementTagNameMap[Name] {
  const created = document.createElement(name)
  if (className) created.className = className
  return created
}

function button(className: string, label: string): HTMLButtonElement {
  const created = element('button', className)
  created.type = 'button'
  created.ariaLabel = label
  return created
}
