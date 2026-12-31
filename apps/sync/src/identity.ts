import { AuthErrorCode, FirebaseAuthError, type Auth } from 'firebase-admin/auth'

/** Turns a sign-in token into the id of a person. */
export interface Identity {
  /** Returns null if the token is not valid. Throws if that cannot be checked now. */
  verify(token: string): Promise<string | null>
}

/** Errors that mean a bad token. Any other means that Firebase could not be reached. */
const BAD_TOKEN = [AuthErrorCode.INVALID_ARGUMENT, AuthErrorCode.ID_TOKEN_EXPIRED, AuthErrorCode.INVALID_ID_TOKEN]

export class FirebaseIdentity implements Identity {
  readonly #auth: Auth

  constructor(auth: Auth) {
    this.#auth = auth
  }

  async verify(token: string): Promise<string | null> {
    try {
      return (await this.#auth.verifyIdToken(token)).uid
    } catch (error) {
      if (error instanceof FirebaseAuthError && BAD_TOKEN.some((code) => error.hasCode(code))) return null
      throw error
    }
  }
}
