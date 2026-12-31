import { createSyncServer } from './server.ts'

const port = Number(process.env.PORT ?? 1234)
const server = createSyncServer()

server.listen(port, () => {
  console.log(`sync server listening on port ${port}`)
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => server.close())
}
