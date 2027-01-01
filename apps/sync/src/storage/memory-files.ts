import { createHash } from 'node:crypto'
import type { FileInfo, Files } from './files.ts'

/** Keeps files in memory, for tests that are not about the storage. */
export class MemoryFiles implements Files {
  readonly #files = new Map<string, { data: Buffer; contentType: string }>()

  get paths(): string[] {
    return [...this.#files.keys()]
  }

  async createUpload(path: string): Promise<string> {
    return `memory:${path}`
  }

  async info(path: string): Promise<FileInfo | null> {
    const file = this.#files.get(path)
    if (!file) return null
    const { data, contentType } = file
    return { bytes: data.length, contentType, hash: createHash('md5').update(data).digest('hex') }
  }

  async link(path: string): Promise<string> {
    return `memory:${path}`
  }

  async read(path: string): Promise<Buffer> {
    const file = this.#files.get(path)
    if (!file) throw new Error(`${path} does not exist`)
    return file.data
  }

  async write(path: string, data: Buffer, contentType: string): Promise<void> {
    this.#files.set(path, { data, contentType })
  }

  async remove(path: string): Promise<void> {
    this.#files.delete(path)
  }
}
