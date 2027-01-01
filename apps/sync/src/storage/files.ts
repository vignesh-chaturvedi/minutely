import { gunzipSync, gzipSync } from 'node:zlib'
import type { getStorage } from 'firebase-admin/storage'

type Bucket = ReturnType<ReturnType<typeof getStorage>['bucket']>

export interface FileInfo {
  bytes: number
  contentType: string
  /** Equal files have equal hashes. */
  hash: string
}

/** Where recordings and other large files are kept. */
export interface Files {
  /** Returns an address that accepts one file with PUT, straight from the page at `origin`. */
  createUpload(path: string, contentType: string, origin: string | undefined): Promise<string>
  /** Returns null if there is no such file. */
  info(path: string): Promise<FileInfo | null>
  /** Returns a link that lets anyone who has it read the file for a while. */
  link(path: string, lifetimeMs: number): Promise<string>
  read(path: string): Promise<Buffer>
  write(path: string, data: Buffer, contentType: string): Promise<void>
  remove(path: string): Promise<void>
}

export async function writeJson(files: Files, path: string, value: unknown): Promise<void> {
  // Not marked as compressed, so that nothing on the way unpacks it.
  await files.write(path, gzipSync(JSON.stringify(value)), 'application/gzip')
}

export async function readJson(files: Files, path: string): Promise<unknown> {
  return (await files.info(path)) && JSON.parse(gunzipSync(await files.read(path)).toString())
}

/** Files in Cloud Storage. */
export class CloudFiles implements Files {
  readonly #bucket: Bucket

  constructor(bucket: Bucket) {
    this.#bucket = bucket
  }

  async createUpload(path: string, contentType: string, origin: string | undefined): Promise<string> {
    const [url] = await this.#bucket.file(path).createResumableUpload({ origin, metadata: { contentType } })
    return url
  }

  async info(path: string): Promise<FileInfo | null> {
    const file = this.#bucket.file(path)
    if (!(await file.exists())[0]) return null
    const [{ size, contentType, md5Hash }] = await file.getMetadata()
    if (!md5Hash) throw new Error(`${path} has no hash`)
    return {
      bytes: Number(size),
      contentType: contentType ?? 'application/octet-stream',
      hash: Buffer.from(md5Hash, 'base64').toString('hex'),
    }
  }

  async link(path: string, lifetimeMs: number): Promise<string> {
    // The emulator has no keys to sign with, and does not ask for a signature.
    const emulator = process.env.STORAGE_EMULATOR_HOST
    if (emulator) return `${emulator}/${this.#bucket.name}/${path}`
    const expires = Date.now() + lifetimeMs
    const [url] = await this.#bucket.file(path).getSignedUrl({ version: 'v4', action: 'read', expires })
    return url
  }

  async read(path: string): Promise<Buffer> {
    return (await this.#bucket.file(path).download())[0]
  }

  async write(path: string, data: Buffer, contentType: string): Promise<void> {
    await this.#bucket.file(path).save(data, { contentType, resumable: false })
  }

  async remove(path: string): Promise<void> {
    await this.#bucket.file(path).delete({ ignoreNotFound: true })
  }
}
