/** Settings the browser needs. None of them is secret: Firebase web keys only name the project. */
export interface ClientConfig {
  syncUrl: string
  firebase: { apiKey: string; authDomain: string; projectId: string }
  /** Host and port of the local sign-in emulator, when there is one. */
  authEmulator: string | null
  /** Off only to measure what goes wrong without it. */
  compositionGate: boolean
}

/** Read for every request, so that one build works in every environment. */
export function readClientConfig(): ClientConfig {
  const {
    SYNC_URL: syncUrl = 'ws://localhost:1234',
    FIREBASE_PROJECT_ID: projectId = 'demo-minutely',
    FIREBASE_API_KEY: apiKey = 'demo',
    FIREBASE_AUTH_DOMAIN: authDomain = `${projectId}.firebaseapp.com`,
    FIREBASE_AUTH_EMULATOR_HOST: authEmulator = null,
    COMPOSITION_GATE: gate = 'on',
  } = process.env
  return { syncUrl, firebase: { apiKey, authDomain, projectId }, authEmulator, compositionGate: gate !== 'off' }
}
