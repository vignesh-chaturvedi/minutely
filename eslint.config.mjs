import { defineConfig, globalIgnores } from 'eslint/config'
import nextVitals from 'eslint-config-next/core-web-vitals'
import nextTypeScript from 'eslint-config-next/typescript'

export default defineConfig([
  ...nextVitals,
  ...nextTypeScript,
  {
    settings: {
      next: { rootDir: 'apps/web' },
      react: { version: '19.3' },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },
  globalIgnores(['**/.next/**', '**/next-env.d.ts', 'playwright-report/**', 'test-results/**']),
])
