import Link from 'next/link'
import { getLocale } from '../lib/locale'
import { messages } from '../lib/messages'

export default async function NotFound() {
  const t = messages[await getLocale()]
  return (
    <main className="home">
      <h1>404</h1>
      <p className="tagline">{t.notFound}</p>
      <Link href="/" className="button">
        {t.home}
      </Link>
    </main>
  )
}
