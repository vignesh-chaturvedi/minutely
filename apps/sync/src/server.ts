import { createServer, type Server } from 'node:http'
import { SCHEMA_VERSION, type HealthResponse } from '@minutely/protocol'

export function createSyncServer(): Server {
  return createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/healthz') {
      const body: HealthResponse = { status: 'ok', schemaVersion: SCHEMA_VERSION }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify(body))
      return
    }
    response.writeHead(404).end()
  })
}
