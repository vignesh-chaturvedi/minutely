'use client'

import { useState } from 'react'
import { useAccount } from './AccountContext'
import { useMessages } from './LocaleContext'

export function SignInButton() {
  const t = useMessages()
  const { signIn } = useAccount()
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle')

  async function onClick() {
    setState('busy')
    await signIn().then(
      () => setState('idle'),
      () => setState('failed'),
    )
  }

  return (
    <>
      <button type="button" className="button button-quiet" disabled={state === 'busy'} onClick={onClick}>
        {t.signIn}
      </button>
      {state === 'failed' && <p role="alert">{t.signInFailed}</p>}
    </>
  )
}

export function AccountControls() {
  const t = useMessages()
  const { account, signOut } = useAccount()
  if (!account) return null
  return (
    <section className="account" aria-label={t.account}>
      <p>{account.isGuest ? t.guestNote : t.signedInAs(account.name ?? t.noName)}</p>
      {account.isGuest ? (
        <SignInButton />
      ) : (
        <button type="button" className="button button-quiet" onClick={() => void signOut()}>
          {t.signOut}
        </button>
      )}
    </section>
  )
}
