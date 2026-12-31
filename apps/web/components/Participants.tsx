'use client'

import { useState, type KeyboardEvent } from 'react'
import { useParticipants, type Session } from '../lib/session'
import { loadUser, MAX_NAME_LENGTH, saveUser } from '../lib/user'
import { useMessages } from './LocaleContext'

export function Participants({ session }: { session: Session }) {
  const t = useMessages()
  const people = useParticipants(session)
  return (
    <ul className="participants" aria-label={t.participants(people.length)}>
      {people.map(({ id, name, color, isSelf }) => {
        const label = isSelf ? `${name} (${t.you})` : name
        return (
          <li key={id} title={label} style={{ backgroundColor: color }}>
            <span aria-hidden>{[...name][0]}</span>
            <span className="visually-hidden">{label}</span>
          </li>
        )
      })}
    </ul>
  )
}

/** The name others see on your caret. */
export function NameField({ session }: { session: Session }) {
  const t = useMessages()
  const [user, setUser] = useState(loadUser)

  function rename(input: HTMLInputElement) {
    const name = input.value.trim()
    if (name === '' || name === user.name) {
      input.value = user.name
      return
    }
    const renamed = { ...user, name }
    setUser(renamed)
    saveUser(renamed)
    session.provider.awareness.setLocalStateField('user', renamed)
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // Enter also confirms a Japanese conversion, and that is not the end of the name. Safari
    // says the conversion is already over by then, but still gives the key the code of an IME.
    const isForIme = event.nativeEvent.isComposing || event.keyCode === 229
    if (event.key === 'Enter' && !isForIme) event.currentTarget.blur()
  }

  return (
    <label className="name-field">
      <span className="visually-hidden">{t.yourName}</span>
      <input
        defaultValue={user.name}
        maxLength={MAX_NAME_LENGTH}
        autoComplete="nickname"
        title={t.yourName}
        onBlur={(event) => rename(event.currentTarget)}
        onKeyDown={onKeyDown}
      />
    </label>
  )
}
