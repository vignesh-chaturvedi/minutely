export interface User {
  name: string
  color: string
}

export const MAX_NAME_LENGTH = 20

const STORAGE_KEY = 'minutely.user'

/** Caret colours. Each one is dark enough for white text on top. */
const COLORS = ['#b3261e', '#9a4a00', '#5f6300', '#1a7a3c', '#00738a', '#2f5fd0', '#7a45c7', '#b02a78']

/** Guest names. Each starts with a different character, which is what the avatar shows. */
const GUESTS = ['きつね', 'うさぎ', 'ねこ', 'かめ', 'ふくろう', 'ぺんぎん', 'りす', 'くま', 'しか', 'いるか']

function pick<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)] as T
}

/** The name and colour that others see. They belong to this browser, not to the account. */
export function loadUser(): User {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<User> | null
    if (typeof saved?.name === 'string' && COLORS.includes(saved.color ?? '')) return saved as User
  } catch {
    // Blocked or damaged storage only means a new guest name.
  }
  const user = { name: pick(GUESTS), color: pick(COLORS) }
  saveUser(user)
  return user
}

export function saveUser(user: User): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(user))
  } catch {
    // The name still works until the page closes.
  }
}
