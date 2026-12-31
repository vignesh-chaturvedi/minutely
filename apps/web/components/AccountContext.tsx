'use client'

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { signInWithGoogle, signOut, watchAccount, type Account } from '../lib/account'
import type { ClientConfig } from '../lib/config'
import { loadUser, MAX_NAME_LENGTH, saveUser } from '../lib/user'

interface AccountValue {
  config: ClientConfig
  /** Null for a moment, until Firebase has answered. */
  account: Account | null
  signIn(): Promise<void>
  signOut(): Promise<void>
}

const AccountContext = createContext<AccountValue | null>(null)

export function AccountProvider({ config: current, children }: { config: ClientConfig; children: ReactNode }) {
  // Changing the language renders the layout again with an equal but new object.
  const [config] = useState(current)
  const [account, setAccount] = useState<Account | null>(null)
  useEffect(() => watchAccount(config, setAccount), [config])

  async function signIn() {
    const signedIn = await signInWithGoogle(config)
    if (!signedIn) return
    if (signedIn.name) saveUser({ ...loadUser(), name: signedIn.name.slice(0, MAX_NAME_LENGTH) })
    // Firebase does not report a guest who became a member, because the id is the same.
    setAccount(signedIn)
  }

  return (
    <AccountContext value={{ config, account, signIn, signOut: () => signOut(config) }}>{children}</AccountContext>
  )
}

export function useAccount(): AccountValue {
  const value = useContext(AccountContext)
  if (!value) throw new Error('AccountProvider is missing')
  return value
}
