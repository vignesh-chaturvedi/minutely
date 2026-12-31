'use client'

import { LINK_ROLES, type LinkRole } from '@minutely/protocol'
import { useState } from 'react'
import { setLinkRole } from '../lib/api'
import { useAccount } from './AccountContext'
import { useMessages } from './LocaleContext'

/** Lets the owner choose what the link allows. */
export function ShareMenu({ id, linkRole }: { id: string; linkRole: LinkRole }) {
  const t = useMessages()
  const { config, account } = useAccount()
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle')
  const [isCopied, setCopied] = useState(false)

  async function change(next: LinkRole) {
    if (!account) return
    setState('busy')
    // The new role comes back from the server, over the connection of the transcript.
    await setLinkRole(config, account, id, next).then(
      () => setState('idle'),
      () => setState('failed'),
    )
  }

  async function copy() {
    await navigator.clipboard.writeText(location.href)
    setCopied(true)
  }

  return (
    <>
      <button type="button" className="button button-quiet" popoverTarget="share">
        {t.share}
      </button>
      <div id="share" popover="auto" className="share-menu" onToggle={() => setCopied(false)}>
        <label htmlFor="link-role">{t.linkRole}</label>
        <select
          id="link-role"
          value={linkRole}
          disabled={state === 'busy'}
          onChange={(event) => void change(event.currentTarget.value as LinkRole)}
        >
          {LINK_ROLES.map((role) => (
            <option key={role} value={role}>
              {t.linkRoles[role]}
            </option>
          ))}
        </select>
        {state === 'failed' && <p role="alert">{t.shareFailed}</p>}
        <button type="button" className="button button-quiet" onClick={() => void copy()}>
          {isCopied ? t.linkCopied : t.copyLink}
        </button>
      </div>
    </>
  )
}
