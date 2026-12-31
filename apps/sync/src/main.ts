import { encodeTranscript } from '@minutely/transcript/document'
import { sampleTranscript } from '@minutely/transcript/sample'
import { createSyncServer } from './server.ts'

// Until transcripts are saved, every room starts as a copy of the sample.
const sample = encodeTranscript(sampleTranscript)
const server = createSyncServer({ loadDocument: () => sample })

const port = await server.listen(Number(process.env.PORT ?? 1234))
console.log(`sync server listening on port ${port}`)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void server.close())
}
