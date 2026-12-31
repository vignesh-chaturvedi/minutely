import { getApps, initializeApp, type FirebaseError } from 'firebase/app'
import {
  connectAuthEmulator,
  getAuth,
  GoogleAuthProvider,
  linkWithPopup,
  onAuthStateChanged,
  signInAnonymously,
  signInWithCredential,
  signInWithPopup,
  signOut as signOutOfFirebase,
  type Auth,
  type AuthError,
  type User,
} from 'firebase/auth'
import type { ClientConfig } from './config'

/** Who is using this browser. Everyone has an account, and starts as a guest. */
export interface Account {
  uid: string
  isGuest: boolean
  name: string | null
  /** Firebase renews the token when it is about to expire. */
  getToken(): Promise<string>
}

const RETRY_MS = 3_000
/** The person changed their mind. That is not a problem to report. */
const CANCELLED = ['auth/popup-closed-by-user', 'auth/cancelled-popup-request', 'auth/user-cancelled']

function openAuth({ firebase, authEmulator }: ClientConfig): Auth {
  const [existing] = getApps()
  if (existing) return getAuth(existing)
  const auth = getAuth(initializeApp(firebase))
  if (authEmulator) connectAuthEmulator(auth, `http://${authEmulator}`, { disableWarnings: true })
  return auth
}

function describe(user: User): Account {
  return {
    uid: user.uid,
    isGuest: user.isAnonymous,
    name: user.displayName ?? user.providerData[0]?.displayName ?? null,
    getToken: () => user.getIdToken(),
  }
}

/** Reports the account now and whenever it changes. Signs in as a guest if there is none. */
export function watchAccount(config: ClientConfig, onChange: (account: Account | null) => void): () => void {
  const auth = openAuth(config)
  let retry: ReturnType<typeof setTimeout> | undefined
  const becomeGuest = () => {
    signInAnonymously(auth).catch(() => {
      retry = setTimeout(becomeGuest, RETRY_MS)
    })
  }
  const stop = onAuthStateChanged(auth, (user) => {
    clearTimeout(retry)
    onChange(user && describe(user))
    if (!user) becomeGuest()
  })
  return () => {
    stop()
    clearTimeout(retry)
  }
}

/** Returns the account, or null if the person closed the window. */
export async function signInWithGoogle(config: ClientConfig): Promise<Account | null> {
  const auth = openAuth(config)
  const google = new GoogleAuthProvider()
  const guest = auth.currentUser
  try {
    // Linking keeps the guest's id, and with it everything they made as a guest.
    const { user } = guest?.isAnonymous ? await linkWithPopup(guest, google) : await signInWithPopup(auth, google)
    return describe(user)
  } catch (error) {
    const { code } = error as FirebaseError
    if (CANCELLED.includes(code)) return null
    // This Google account was used here before. Switch to it.
    const credential =
      code === 'auth/credential-already-in-use' && GoogleAuthProvider.credentialFromError(error as AuthError)
    if (!credential) throw error
    return describe((await signInWithCredential(auth, credential)).user)
  }
}

export const signOut = (config: ClientConfig): Promise<void> => signOutOfFirebase(openAuth(config))
