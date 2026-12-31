import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import { LocaleProvider } from '../components/LocaleContext'
import { getLocale } from '../lib/locale'
import { messages } from '../lib/messages'
import './globals.css'

export async function generateMetadata(): Promise<Metadata> {
  return { title: 'Minutely', description: messages[await getLocale()].tagline }
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = await getLocale()
  return (
    <html lang={locale}>
      <body>
        <LocaleProvider locale={locale}>{children}</LocaleProvider>
      </body>
    </html>
  )
}
