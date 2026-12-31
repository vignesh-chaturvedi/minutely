'use client'

import { createContext, useContext, type ReactNode } from 'react'
import { messages, type Locale, type Messages } from '../lib/messages'

const LocaleContext = createContext<Locale>('ja')

export function LocaleProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  return <LocaleContext value={locale}>{children}</LocaleContext>
}

export const useLocale = (): Locale => useContext(LocaleContext)
export const useMessages = (): Messages => messages[useLocale()]
