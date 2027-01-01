import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['{apps,packages}/*/src/**/*.test.ts', 'bench/accuracy/*.test.ts', 'scripts/**/*.test.ts'],
          exclude: ['**/*.emulator.test.ts'],
          // Real sockets are quick, but CI machines are sometimes busy.
          testTimeout: 15_000,
        },
      },
      {
        test: {
          name: 'emulators',
          include: ['firebase/**/*.test.ts', 'apps/*/src/**/*.emulator.test.ts'],
          testTimeout: 60_000,
        },
      },
    ],
  },
})
