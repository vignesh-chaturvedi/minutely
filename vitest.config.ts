import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['{apps,packages}/*/src/**/*.test.ts', 'scripts/**/*.test.ts'],
          // Real sockets are quick, but CI machines are sometimes busy.
          testTimeout: 15_000,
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
