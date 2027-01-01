/**
 * Compares the transcription services on the recordings that build.ts has made.
 *
 *   node --env-file=.env.local bench/accuracy/run.ts 10 180
 *
 * Results of the services are kept in .accuracy/, so running this again costs nothing.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { AmiVoice } from '@minutely/sync/transcription/amivoice'
import { ElevenLabs } from '@minutely/sync/transcription/elevenlabs'
import type { Transcriber } from '@minutely/sync/transcription/transcriber'
import { round, saveResult } from '../results.ts'
import { characterErrorRate, speakerErrorRates, type Turn } from './score.ts'

const HOUR = 60 * 60_000
/** Prices per hour of audio, as published in December 2026. */
const PRICES: Record<string, string> = { elevenlabs: '$0.20', amivoice: '¥99' }

const { ELEVENLABS_API_KEY, AMIVOICE_API_KEY } = process.env
// Without the webhook secret, so that the answer comes back to this script.
const services: Transcriber[] = [
  ...(ELEVENLABS_API_KEY ? [new ElevenLabs({ apiKey: ELEVENLABS_API_KEY })] : []),
  ...(AMIVOICE_API_KEY ? [new AmiVoice({ apiKey: AMIVOICE_API_KEY })] : []),
]
if (services.length === 0) throw new Error('set ELEVENLABS_API_KEY or AMIVOICE_API_KEY in .env.local')

const folder = new URL('../../.accuracy/', import.meta.url)
const results = []
for (const minutes of process.argv.slice(2).map(Number)) {
  const turns = JSON.parse(readFileSync(new URL(`${minutes}min.json`, folder), 'utf8')) as Turn[]
  for (const service of services) {
    const { result, seconds } = await transcribe(service, minutes)
    const words = service.words(result)
    const [whole = 0] = speakerErrorRates(turns, words, Infinity)
    results.push({
      service: service.name,
      minutes,
      characterErrorPercent: round(characterErrorRate(turns, words) * 100),
      wrongSpeakerPercent: round(whole * 100),
      wrongSpeakerPercentByHour: speakerErrorRates(turns, words, HOUR).map((rate) => round(rate * 100)),
      speakersFound: new Set(words.map(({ speaker }) => speaker)).size,
      seconds: round(seconds),
      pricePerHour: PRICES[service.name.split('-')[0]!],
    })
  }
}
console.table(results)
saveResult('accuracy', { material: 'Common Voice Japanese, sentences read aloud by 4 people', results })

async function transcribe(service: Transcriber, minutes: number): Promise<{ result: unknown; seconds: number }> {
  const saved = new URL(`${minutes}min-${service.name}.json`, folder)
  if (existsSync(saved)) return JSON.parse(readFileSync(saved, 'utf8')) as { result: unknown; seconds: number }
  const audio = {
    transcriptId: 'accuracy',
    contentType: 'audio/mpeg',
    link: () => Promise.reject(new Error('this recording has no link')),
    read: async () => readFileSync(new URL(`${minutes}min.mp3`, folder)),
  }
  const start = performance.now()
  const started = await service.start(audio, new AbortController().signal)
  let result = 'result' in started ? started.result : null
  while (!result && 'jobId' in started) {
    await sleep(5_000)
    result = await service.collect(started.jobId)
  }
  const answer = { result, seconds: (performance.now() - start) / 1000 }
  writeFileSync(saved, JSON.stringify(answer))
  return answer
}
