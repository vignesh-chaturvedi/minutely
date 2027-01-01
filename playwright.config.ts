import { defineConfig, devices } from '@playwright/test'

const webPort = 3100
const syncPort = 1235

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error('The browser tests need the Firebase emulators: pnpm with-emulators "pnpm test:e2e"')
}
// The emulators tell us which project they run.
const FIREBASE_PROJECT_ID = process.env.GCLOUD_PROJECT!
const { COMPOSITION_GATE = 'on' } = process.env
process.env.E2E_SYNC_SERVER = `http://localhost:${syncPort}`

export default defineConfig({
  testDir: 'e2e',
  forbidOnly: !!process.env.CI,
  retries: 0,
  fullyParallel: true,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${webPort}`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      // Always the production build: development mode behaves differently.
      command: `pnpm --filter @minutely/web build && pnpm --filter @minutely/web start --port ${webPort}`,
      env: { SYNC_URL: `ws://localhost:${syncPort}`, FIREBASE_PROJECT_ID, COMPOSITION_GATE },
      url: `http://localhost:${webPort}`,
      timeout: 120_000,
    },
    {
      command: 'pnpm --filter @minutely/sync start',
      env: { PORT: String(syncPort), FIREBASE_PROJECT_ID, TRANSCRIBER: 'fixture' },
      url: `http://localhost:${syncPort}/healthz`,
    },
  ],
})
