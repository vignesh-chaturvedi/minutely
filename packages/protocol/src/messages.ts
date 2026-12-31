import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'

/**
 * The messages the browser and the server exchange. The bytes are the standard
 * Yjs WebSocket format, so other Yjs clients and servers understand them.
 *
 * Both sides open with sync-step-1 ("this is what I have") and answer the other
 * side's with sync-step-2 ("this is what you are missing"). After that, each edit
 * is one update.
 */
export type Message =
  | { type: 'sync-step-1'; stateVector: Uint8Array }
  | { type: 'sync-step-2'; update: Uint8Array }
  | { type: 'update'; update: Uint8Array }
  /** Who is here and where their caret is. Never saved. */
  | { type: 'awareness'; update: Uint8Array }
  | { type: 'query-awareness' }

const SYNC = 0
const AWARENESS = 1
const QUERY_AWARENESS = 3

const SYNC_STEP_1 = 0
const SYNC_STEP_2 = 1
const SYNC_UPDATE = 2

export function encodeMessage(message: Message): Uint8Array {
  return encoding.encode((encoder) => {
    const write = (header: number[], payload?: Uint8Array) => {
      for (const value of header) encoding.writeVarUint(encoder, value)
      if (payload) encoding.writeVarUint8Array(encoder, payload)
    }
    switch (message.type) {
      case 'sync-step-1':
        return write([SYNC, SYNC_STEP_1], message.stateVector)
      case 'sync-step-2':
        return write([SYNC, SYNC_STEP_2], message.update)
      case 'update':
        return write([SYNC, SYNC_UPDATE], message.update)
      case 'awareness':
        return write([AWARENESS], message.update)
      case 'query-awareness':
        return write([QUERY_AWARENESS])
    }
  })
}

/** Throws when the bytes are not a known message. */
export function decodeMessage(bytes: Uint8Array): Message {
  const decoder = decoding.createDecoder(bytes)
  const type = decoding.readVarUint(decoder)
  switch (type) {
    case SYNC: {
      const step = decoding.readVarUint(decoder)
      const payload = decoding.readVarUint8Array(decoder)
      if (step === SYNC_STEP_1) return { type: 'sync-step-1', stateVector: payload }
      if (step === SYNC_STEP_2) return { type: 'sync-step-2', update: payload }
      if (step === SYNC_UPDATE) return { type: 'update', update: payload }
      throw new Error(`Unknown sync message ${step}`)
    }
    case AWARENESS:
      return { type: 'awareness', update: decoding.readVarUint8Array(decoder) }
    case QUERY_AWARENESS:
      return { type: 'query-awareness' }
    default:
      throw new Error(`Unknown message type ${type}`)
  }
}
