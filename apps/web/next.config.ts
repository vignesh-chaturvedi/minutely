import path from 'node:path'
import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  // Stop `next dev` from writing an AGENTS.md file into the repository.
  agentRules: false,
  experimental: { agentUpgrade: false },
  turbopack: { root: path.join(import.meta.dirname, '../..') },
}

export default nextConfig
