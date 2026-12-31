import type { SyncProvider } from '@minutely/sync-client'
import { findChange, followPlace } from '@minutely/transcript/place'
import { Extension } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import {
  absolutePositionToRelativePosition,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
  type SyncPluginState,
} from '@tiptap/y-tiptap'
import * as Y from 'yjs'

/**
 * ProseMirror still reads the last text and tidies up for 20 ms after a conversion
 * ends. Someone typing on without a pause also starts the next one within this time.
 */
const SETTLE_MS = 30

/**
 * While someone converts kana to kanji, the text belongs to their IME. If an edit by
 * another person redraws it, the browser forgets the conversion, and the unfinished
 * letters stay behind. So everything others do waits until the conversion ends.
 *
 * Unfinished letters are not sent either. If someone split the paragraph, Yjs would copy
 * them into the new half, and picking the kanji would no longer replace the copy.
 *
 * See https://github.com/ueberdosis/tiptap/issues/8817.
 */
export const CompositionGate = Extension.create<{ provider: SyncProvider }>({
  name: 'compositionGate',

  addProseMirrorPlugins() {
    const { provider } = this.options
    return [
      new Plugin({
        view(view) {
          let before = view.state.doc
          let isHeld = false
          let settling: ReturnType<typeof setTimeout> | undefined

          const hold = () => {
            clearTimeout(settling)
            settling = undefined
            if (isHeld) return
            isHeld = true
            before = view.state.doc
            provider.hold()
          }
          const release = () => {
            settling = undefined
            // ProseMirror can redraw while a conversion starts, which looks like an end.
            if (view.composing) return
            isHeld = false
            provider.release(keepTogether(view, before))
          }
          const releaseSoon = () => {
            if (isHeld) settling ??= setTimeout(release, SETTLE_MS)
          }

          // Before ProseMirror sees the event, so that its document has no unfinished letters yet.
          view.dom.addEventListener('compositionstart', hold, true)
          view.dom.addEventListener('compositionend', releaseSoon)
          return {
            // In case a browser never reports the end. ProseMirror notices that by itself.
            update: () => {
              if (!view.composing) releaseSoon()
            },
            destroy() {
              view.dom.removeEventListener('compositionstart', hold, true)
              view.dom.removeEventListener('compositionend', releaseSoon)
              clearTimeout(settling)
              provider.release()
            },
          }
        },
      }),
    ]
  },
})

/**
 * Returns a function that keeps the finished word where it was written, to be called after
 * each edit by others. Yjs leaves the word behind when they split the paragraph before it,
 * and deletes it when they join the paragraph to the one above.
 */
function keepTogether(view: EditorView, before: ProseMirrorNode): () => void {
  const { doc: shared, type, binding } = ySyncPluginKey.getState(view.state) as SyncPluginState
  const word = findChange(before, view.state.doc)
  const text = word ? view.state.doc.textBetween(word.from, word.newTo, '\n') : ''
  if (!word || text === '' || text.includes('\n')) return () => {}

  /** Yjs remembers the letter before a position, so this is the first letter of the word. */
  const anchorAt = (place: number) => absolutePositionToRelativePosition(place + 1, type, binding.mapping)
  /** How much we have written. */
  const ownClock = () => Y.getState(shared.store, shared.clientID)

  let place = word.from
  let anchor = anchorAt(place)
  let clock = ownClock()
  let latest = view.state.doc
  let others = view.state.tr.delete(place, place + text.length).doc
  let isLost = false

  /**
   * The word must never appear twice, so in doubt it stays where Yjs put it. The binding can
   * also move the word by itself: it then writes a copy and deletes the original.
   */
  const findWord = (): number | 'deleted' | 'lost' => {
    if (ownClock() !== clock) return 'lost'
    if (anchor.item && Y.getItem(shared.store, anchor.item).deleted) return 'deleted'
    const end = relativePositionToAbsolutePosition(shared, type, anchor, binding.mapping)
    if (end === null) return 'lost'
    const start = end - 1
    return view.state.doc.textBetween(start, start + text.length) === text ? start : 'lost'
  }

  return () => {
    const { doc, tr } = view.state
    if (isLost || doc === latest) return
    const found = findWord()
    if (found === 'lost') {
      isLost = true
      return
    }
    if (found !== 'deleted') tr.delete(found, found + text.length)
    const target = followPlace(others, tr.doc, place)
    others = tr.doc
    if (target !== null && (found === 'deleted' || !isSameBlock(others, found, target))) {
      tr.insertText(text, target)
      view.dispatch(tr.setSelection(TextSelection.create(tr.doc, target + text.length)))
      anchor = anchorAt(target)
      clock = ownClock()
      place = target
    } else if (found === 'deleted') {
      isLost = true
    } else {
      place = found
    }
    latest = view.state.doc
  }
}

const isSameBlock = (doc: ProseMirrorNode, a: number, b: number): boolean =>
  doc.resolve(a).index(0) === doc.resolve(b).index(0)
