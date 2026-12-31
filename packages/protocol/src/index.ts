/**
 * Version of the shared document's structure. The browser and the sync server
 * must agree on it, because an editor with an older schema can delete content
 * it does not recognise.
 */
export const SCHEMA_VERSION = 1

export interface HealthResponse {
  status: 'ok'
  schemaVersion: number
}
