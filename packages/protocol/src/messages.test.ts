import { describe, expect, test } from 'vitest'
import { CloseCode, decodeMessage, encodeMessage, isFinalClose, isRoomId, type Access, type Message } from './index.ts'

const payload = new Uint8Array([1, 2, 3])

/** Expected bytes, written out by hand from the Yjs protocol: type, step, length, payload. */
const standard: [Message, number[]][] = [
  [{ type: 'sync-step-1', stateVector: payload }, [0, 0, 3, 1, 2, 3]],
  [{ type: 'sync-step-2', update: payload }, [0, 1, 3, 1, 2, 3]],
  [{ type: 'update', update: payload }, [0, 2, 3, 1, 2, 3]],
  [{ type: 'awareness', update: payload }, [1, 3, 1, 2, 3]],
  [{ type: 'query-awareness' }, [3]],
]

describe('messages', () => {
  test.each(standard)('$type has the standard bytes', (message, bytes) => {
    expect([...encodeMessage(message)]).toEqual(bytes)
    expect(decodeMessage(new Uint8Array(bytes))).toEqual(message)
  })

  test.each<Message>([
    { type: 'sign-in', token: 'a.b.c' },
    { type: 'access', access: { role: 'owner', linkRole: 'none' } },
    { type: 'saved', count: 300 },
  ])('$type survives a round trip', (message) => {
    expect(decodeMessage(encodeMessage(message))).toEqual(message)
  })

  test('an unknown role is rejected', () => {
    const access = { role: 'admin', linkRole: 'edit' } as unknown as Access
    expect(() => decodeMessage(encodeMessage({ type: 'access', access }))).toThrow('Unknown role')
  })

  test.each([[[]], [[0]], [[0, 9, 0]], [[7]], [[0, 2, 200, 1]]])('rejects %j', (bytes) => {
    expect(() => decodeMessage(new Uint8Array(bytes))).toThrow()
  })
})

test('only refusals stop a client from reconnecting', () => {
  expect(isFinalClose(CloseCode.OutdatedClient)).toBe(true)
  expect(isFinalClose(CloseCode.MessageTooBig)).toBe(true)
  expect(isFinalClose(CloseCode.ServerRestart)).toBe(false)
  expect(isFinalClose(CloseCode.ServerBusy)).toBe(false)
  expect(isFinalClose(1006)).toBe(false)
})

test.each([
  ['demo', true],
  ['a_B-9', true],
  ['', false],
  ['a/b', false],
  ['会議', false],
  ['x'.repeat(65), false],
])('isRoomId(%j) is %s', (value, expected) => {
  expect(isRoomId(value)).toBe(expected)
})
