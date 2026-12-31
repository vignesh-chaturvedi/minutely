import { readFile } from 'node:fs/promises'
import {
  assertFails,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing'
import { deleteApp as deleteClientApp, initializeApp as initializeClientApp } from 'firebase/app'
import { connectAuthEmulator, getAuth as getClientAuth, signInAnonymously } from 'firebase/auth'
import { doc, getDoc, setDoc } from 'firebase/firestore'
import { getBytes, ref, uploadString } from 'firebase/storage'
import { deleteApp, initializeApp, type App } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore } from 'firebase-admin/firestore'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

const projectId = 'demo-minutely'
let rules: RulesTestEnvironment
let admin: App

beforeAll(async () => {
  rules = await initializeTestEnvironment({
    projectId,
    firestore: { rules: await readFile('firebase/firestore.rules', 'utf8') },
    storage: { rules: await readFile('firebase/storage.rules', 'utf8') },
  })
  admin = initializeApp({ projectId })
})

beforeEach(() => rules.clearFirestore())

afterAll(async () => {
  await rules.cleanup()
  await deleteApp(admin)
})

describe('browser access is denied', () => {
  test.each(['signed out', 'signed in'])('to Firestore when %s', async (state) => {
    const context =
      state === 'signed in' ? rules.authenticatedContext('alice') : rules.unauthenticatedContext()
    const transcript = doc(context.firestore(), 'transcripts/t1')
    await assertFails(getDoc(transcript))
    await assertFails(setDoc(transcript, { title: '定例会議' }))
  })

  test('to Storage when signed in', async () => {
    const file = ref(rules.authenticatedContext('alice').storage(), 'audio/t1.mp3')
    await assertFails(getBytes(file))
    await assertFails(uploadString(file, 'audio'))
  })
})

describe('server access', () => {
  test('stores bytes, and refuses a second write to the same log entry', async () => {
    const entry = getFirestore(admin).doc('transcripts/t1/updates/0000000001')
    await entry.create({ data: Buffer.from([1, 2, 3]) })

    await expect(entry.create({ data: Buffer.from([9]) })).rejects.toThrow(/ALREADY_EXISTS/)
    expect((await entry.get()).get('data')).toEqual(Buffer.from([1, 2, 3]))
  })

  test('verifies the token of an anonymous user', async () => {
    const client = initializeClientApp({ projectId, apiKey: 'demo' }, 'auth-test')
    const auth = getClientAuth(client)
    connectAuthEmulator(auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, {
      disableWarnings: true,
    })
    const { user } = await signInAnonymously(auth)
    const token = await getAuth(admin).verifyIdToken(await user.getIdToken())
    expect(token.uid).toBe(user.uid)
    await deleteClientApp(client)
  })
})
