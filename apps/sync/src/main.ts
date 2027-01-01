import { encodeTranscript } from '@minutely/transcript/document'
import { sampleTranscript } from '@minutely/transcript/sample'
import { initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore } from 'firebase-admin/firestore'
import { getStorage } from 'firebase-admin/storage'
import { FirebaseIdentity } from './identity.ts'
import { createSyncServer } from './server.ts'
import { CloudFiles } from './storage/files.ts'
import { FirestoreStore } from './storage/firestore-store.ts'
import { chooseTranscriber } from './transcription/choose.ts'

const { PORT = '1234', FIREBASE_PROJECT_ID = 'demo-minutely' } = process.env
const { STORAGE_BUCKET = `${FIREBASE_PROJECT_ID}.firebasestorage.app` } = process.env

// The Firebase library finds the emulators through FIRESTORE_EMULATOR_HOST and
// similar names. Without them it uses the real project.
const app = initializeApp({ projectId: FIREBASE_PROJECT_ID })

const transcriber = chooseTranscriber(process.env)
if (!transcriber) console.warn('no transcription service is set up, so recordings cannot be added (see .env.example)')

const server = createSyncServer({
  store: new FirestoreStore(getFirestore(app)),
  identity: new FirebaseIdentity(getAuth(app)),
  template: { title: sampleTranscript.title, document: encodeTranscript(sampleTranscript) },
  ...(transcriber && { recordings: { files: new CloudFiles(getStorage(app).bucket(STORAGE_BUCKET)), transcriber } }),
})

const port = await server.listen(Number(PORT))
console.log(`sync server listening on port ${port}`)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  // Firebase keeps connections open, which would keep the process alive.
  process.once(signal, () => void server.close().then(() => process.exit()))
}
