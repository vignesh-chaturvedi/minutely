import { cookies } from 'next/headers'
import { toLocale, type Locale } from './messages'

export const LOCALE_COOKIE = 'locale'

export async function getLocale(): Promise<Locale> {
  return toLocale((await cookies()).get(LOCALE_COOKIE)?.value)
}
