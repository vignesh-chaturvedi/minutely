import { defineConfig, devices } from '@playwright/test'

const webPort = 3100
const syncPort = 1235

export default defineConfig({
  testDir: 'e2e',
  forbidOnly: !!process.env.CI,
  retries: 0,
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
      url: `http://localhost:${webPort}`,
      timeout: 120_000,
    },
    {
      command: 'pnpm --filter @minutely/sync start',
      env: { PORT: String(syncPort) },
      url: `http://localhost:${syncPort}/healthz`,
    },
  ],
})
