import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { TextBlock } from './timing.ts'

/** The blocks of an editor document, in the form that the word times need. */
export function textBlocks(doc: ProseMirrorNode): TextBlock[] {
  return doc.content.content.map((node) => ({
    segmentId: (node.attrs.segmentId as string | null | undefined) ?? null,
    text: node.textContent,
  }))
}

/** The position in the document where the text of a block starts. */
export function blockStart(doc: ProseMirrorNode, block: number): number {
  let position = 1
  for (let index = 0; index < block; index += 1) position += doc.child(index).nodeSize
  return position
}
