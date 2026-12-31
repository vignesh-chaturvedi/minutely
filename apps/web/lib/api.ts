import type { LinkRole } from '@minutely/protocol'
import type { Account } from './account'
import type { ClientConfig } from './config'

export interface TranscriptSummary {
  id: string
  title: string
  createdAt: string
}

async function request<T>(
  { syncUrl }: ClientConfig,
  account: Account,
  method: string,
  path: string,
  body?: object,
): Promise<T> {
  const response = await fetch(syncUrl.replace(/^ws/, 'http') + path, {
    method,
    headers: { authorization: `Bearer ${await account.getToken()}`, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}`)
  return (await response.json()) as T
}

export async function listTranscripts(config: ClientConfig, account: Account): Promise<TranscriptSummary[]> {
  const { transcripts } = await request<{ transcripts: TranscriptSummary[] }>(config, account, 'GET', '/transcripts')
  return transcripts
}

export async function createTranscript(config: ClientConfig, account: Account): Promise<string> {
  return (await request<{ id: string }>(config, account, 'POST', '/transcripts')).id
}

export async function setLinkRole(
  config: ClientConfig,
  account: Account,
  id: string,
  linkRole: LinkRole,
): Promise<void> {
  await request(config, account, 'PATCH', `/transcripts/${id}`, { linkRole })
}
