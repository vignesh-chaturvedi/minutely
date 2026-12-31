'use server'

import { cookies } from 'next/headers'
import { LOCALE_COOKIE } from '../lib/locale'
import { toLocale } from '../lib/messages'

export async function setLocale(form: FormData): Promise<void> {
  const locale = toLocale(String(form.get('locale')))
  const oneYear = 60 * 60 * 24 * 365
  ;(await cookies()).set(LOCALE_COOKIE, locale, { maxAge: oneYear, sameSite: 'lax' })
}
