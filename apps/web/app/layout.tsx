import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import { AccountProvider } from '../components/AccountContext'
import { LocaleProvider } from '../components/LocaleContext'
import { readClientConfig } from '../lib/config'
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
        <LocaleProvider locale={locale}>
          <AccountProvider config={readClientConfig()}>{children}</AccountProvider>
        </LocaleProvider>
      </body>
    </html>
  )
}
