/**
 * The real server on the real store, for the kill test. It saves and compacts far
 * more often than usual, so that a random moment is likely to interrupt something.
 */
import { initializeApp } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import { createSyncServer } from './server.ts'
import { FirestoreStore } from './storage/firestore-store.ts'
import { testOptions } from './testing.ts'

const server = createSyncServer({
  ...testOptions(),
  store: new FirestoreStore(getFirestore(initializeApp({ projectId: process.env.GCLOUD_PROJECT }))),
  saving: { delayMs: 15, maxEntries: 3 },
})
console.log(await server.listen(0, '127.0.0.1'))
