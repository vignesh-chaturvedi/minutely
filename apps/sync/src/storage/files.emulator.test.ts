import { randomUUID } from 'node:crypto'
import { initializeApp } from 'firebase-admin/app'
import { getStorage } from 'firebase-admin/storage'
import { expect, test } from 'vitest'
import { CloudFiles, readJson, writeJson } from './files.ts'

const app = initializeApp({ projectId: process.env.GCLOUD_PROJECT! }, 'files-test')
const files = new CloudFiles(getStorage(app).bucket(`${process.env.GCLOUD_PROJECT}.firebasestorage.app`))

test('a page can upload a file to the address, and anyone with the link can read any part of it', async () => {
  const path = `audio/someone/${randomUUID()}`
  const origin = 'http://localhost:3100'
  const url = await files.createUpload(path, 'audio/mpeg', origin)
  expect(await files.info(path)).toBeNull()

  const sent = await fetch(url, { method: 'PUT', headers: { origin }, body: 'one two three' })
  expect(sent.status).toBe(200)
  expect(sent.headers.get('access-control-allow-origin')).toBe(origin)
  expect(await files.info(path)).toEqual({
    bytes: 13,
    contentType: 'audio/mpeg',
    hash: '5e4fe0155703dde467f3ab234e6f966f',
  })

  // Seeking in a long recording only works if the storage can send a part of it.
  const part = await fetch(await files.link(path, 60_000), { headers: { range: 'bytes=4-6' } })
  expect(part.status).toBe(206)
  expect(await part.text()).toBe('two')

  await files.remove(path)
  await files.remove(path)
  expect(await files.info(path)).toBeNull()
})

test('saves and reads values', async () => {
  const path = `timings/${randomUUID()}.json.gz`
  expect(await readJson(files, path)).toBeNull()
  await writeJson(files, path, { words: ['会議', 1, 2] })
  expect(await readJson(files, path)).toEqual({ words: ['会議', 1, 2] })
})
