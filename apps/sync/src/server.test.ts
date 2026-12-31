import type { AddressInfo } from 'node:net'
import { SCHEMA_VERSION } from '@minutely/protocol'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { createSyncServer } from './server.ts'

let server: ReturnType<typeof createSyncServer>
let origin: string

beforeEach(async () => {
  server = createSyncServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterEach(() => new Promise((resolve) => server.close(resolve)))

test('health check reports the schema version', async () => {
  const response = await fetch(`${origin}/healthz`)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ status: 'ok', schemaVersion: SCHEMA_VERSION })
})

test('unknown paths return 404', async () => {
  expect((await fetch(`${origin}/nope`)).status).toBe(404)
})
