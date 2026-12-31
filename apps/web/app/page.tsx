import Link from 'next/link'
import { LocaleSwitch } from '../components/LocaleSwitch'
import { getLocale } from '../lib/locale'
import { messages } from '../lib/messages'

export default async function HomePage() {
  const t = messages[await getLocale()]
  return (
    <main className="home">
      <h1>Minutely</h1>
      <p className="tagline">{t.tagline}</p>
      <Link href="/t/demo" className="button">
        {t.openSample}
      </Link>
      <p className="hint">{t.sampleNote}</p>
      <LocaleSwitch />
    </main>
  )
}
