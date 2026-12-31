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
import { FirebaseIdentity } from '../apps/sync/src/identity.ts'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

const projectId = process.env.GCLOUD_PROJECT!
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

describe('sign-in', () => {
  test('accepts the token of a guest, and nothing else', async () => {
    const client = initializeClientApp({ projectId, apiKey: 'demo' }, 'auth-test')
    const auth = getClientAuth(client)
    connectAuthEmulator(auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, {
      disableWarnings: true,
    })
    const { user } = await signInAnonymously(auth)
    const identity = new FirebaseIdentity(getAuth(admin))
    expect(await identity.verify(await user.getIdToken())).toBe(user.uid)
    expect(await identity.verify('nonsense')).toBeNull()
    await deleteClientApp(client)
  })
})
