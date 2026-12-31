import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['{apps,packages}/*/src/**/*.test.ts', 'scripts/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'emulators',
          include: ['firebase/**/*.test.ts'],
          testTimeout: 20_000,
        },
      },
    ],
  },
})
