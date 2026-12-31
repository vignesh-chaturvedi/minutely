import { followPlace } from '@minutely/transcript/place'
import { Extension } from '@tiptap/core'
import { Plugin, TextSelection } from '@tiptap/pm/state'
import { ySyncPluginKey, type SyncPluginState } from '@tiptap/y-tiptap'

/**
 * Keeps the caret where it was in the text when someone else edits.
 *
 * The Yjs binding remembers the caret as "after this letter". That goes wrong when they
 * split our paragraph, because Yjs then deletes the second half and writes it again as
 * new letters. The caret would jump up to the first half.
 */
export const KeepPlace = Extension.create({
  name: 'keepPlace',

  addProseMirrorPlugins: () => [
    new Plugin({
      appendTransaction(transactions, { doc, selection }, { doc: changed, selection: restored, tr }) {
        const isTheirs = transactions.some((transaction) => {
          const change = transaction.getMeta(ySyncPluginKey) as Partial<SyncPluginState> | undefined
          // Undo brings back the caret of that time, and should.
          return change?.isChangeOrigin && !change.isUndoRedoOperation
        })
        if (!isTheirs || !(selection instanceof TextSelection)) return null
        const anchor = followPlace(doc, changed, selection.anchor) ?? restored.anchor
        const head = followPlace(doc, changed, selection.head) ?? restored.head
        const followed = TextSelection.between(changed.resolve(anchor), changed.resolve(head))
        return followed.eq(restored) ? null : tr.setSelection(followed)
      },
    }),
  ],
})
