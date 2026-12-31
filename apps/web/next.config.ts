import { existsSync } from 'node:fs'
import path from 'node:path'
import type { NextConfig } from 'next'

const root = path.join(import.meta.dirname, '../..')

// The web app and the sync server share one settings file.
const settings = path.join(root, '.env.local')
if (existsSync(settings)) process.loadEnvFile(settings)

const nextConfig: NextConfig = {
  // Stop `next dev` from writing an AGENTS.md file into the repository.
  agentRules: false,
  experimental: { agentUpgrade: false },
  turbopack: { root },
}

export default nextConfig
