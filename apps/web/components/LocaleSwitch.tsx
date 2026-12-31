'use client'

import { setLocale } from '../app/actions'
import type { Locale } from '../lib/messages'
import { useLocale, useMessages } from './LocaleContext'

const options: { locale: Locale; label: string }[] = [
  { locale: 'ja', label: '日本語' },
  { locale: 'en', label: 'English' },
]

export function LocaleSwitch() {
  const current = useLocale()
  const t = useMessages()
  return (
    <form action={setLocale} className="locale-switch" role="group" aria-label={t.language}>
      {options.map(({ locale, label }) => (
        <button key={locale} name="locale" value={locale} lang={locale} aria-pressed={locale === current}>
          {label}
        </button>
      ))}
    </form>
  )
}
