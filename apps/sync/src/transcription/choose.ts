import { AmiVoice } from './amivoice.ts'
import { ElevenLabs } from './elevenlabs.ts'
import { Fixture } from './fixture.ts'
import type { Transcriber } from './transcriber.ts'

/** Returns the transcription service that the environment asks for, or null if there is none. */
export function chooseTranscriber(env: NodeJS.ProcessEnv): Transcriber | null {
  const { ELEVENLABS_API_KEY, ELEVENLABS_WEBHOOK_SECRET, AMIVOICE_API_KEY } = env
  const services: Record<string, () => Transcriber | null> = {
    elevenlabs: () =>
      ELEVENLABS_API_KEY
        ? new ElevenLabs({ apiKey: ELEVENLABS_API_KEY, webhookSecret: ELEVENLABS_WEBHOOK_SECRET || undefined })
        : null,
    amivoice: () => (AMIVOICE_API_KEY ? new AmiVoice({ apiKey: AMIVOICE_API_KEY }) : null),
    fixture: () => new Fixture(),
  }
  const name = env.TRANSCRIBER || 'elevenlabs'
  const create = services[name]
  if (!create) throw new Error(`TRANSCRIBER must be one of ${Object.keys(services).join(', ')}, not ${name}`)
  return create()
}
