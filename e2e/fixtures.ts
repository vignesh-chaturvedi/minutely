import { test as base, expect, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { createSample, guestToken } from '../apps/sync/src/testing.ts'

/** On a Mac, Home and End scroll the page before they move the caret. */
const isMac = process.platform === 'darwin'
export const LINE_START = isMac ? 'Meta+ArrowLeft' : 'Home'
export const LINE_END = isMac ? 'Meta+ArrowRight' : 'End'

export interface Person {
  page: Page
  transcript: Locator
  status: Locator
  /** The paragraph that contains this text. */
  paragraph(text: string): Locator
  /** All the text, one line per paragraph or heading. */
  lines(): Promise<string[]>
  /** Pulls the plug, or puts it back. */
  setOnline(isOnline: boolean): Promise<void>
}

interface Fixtures {
  /** A new copy of the sample, which everyone with the link may edit. */
  room: string
  /** A new browser profile that knows its owner's name. */
  profile(name: string): Promise<BrowserContext>
  /** Opens a transcript as another person, in a new profile unless one is given. */
  join(name: string, options?: { context?: BrowserContext; id?: string }): Promise<Person>
}

/**
 * Playwright can take a page offline, but that leaves open WebSockets open. So the
 * sockets go through here, where they can really be cut.
 */
async function pluggable(page: Page): Promise<Person['setOnline']> {
  const cuts = new Set<() => Promise<unknown>>()
  let isPlugged = true
  await page.routeWebSocket(/\/rooms\//, (socket) => {
    if (!isPlugged) return void socket.close({ code: 1001 })
    const server = socket.connectToServer()
    cuts.add(() => Promise.all([socket.close({ code: 1001 }), server.close()]))
  })
  return async (isOnline) => {
    isPlugged = isOnline
    if (!isOnline) for (const cut of cuts) await cut().catch(() => {})
    cuts.clear()
    // This also fires the events that browsers send when the network comes and goes.
    await page.context().setOffline(!isOnline)
  }
}

/**
 * Fails on any error in the browser console. That includes the one Yjs logs when
 * two copies of it are loaded, which would silently break syncing.
 */
export const test = base.extend<Fixtures>({
  room: async ({}, provide) => provide(await createSample(process.env.E2E_SYNC_SERVER!, await guestToken())),

  profile: async ({ browser }, provide) => {
    const errors: string[] = []
    const contexts: BrowserContext[] = []
    await provide(async (name) => {
      const context = await browser.newContext()
      contexts.push(context)
      context.on('weberror', (error) => errors.push(`${name}: ${error.error().message}`))
      context.on('console', (message) => {
        if (message.type() === 'error') errors.push(`${name}: ${message.text()}`)
      })
      await context.addInitScript((user) => {
        // A new tab starts on a blank page, which has no storage.
        if (!location.protocol.startsWith('http')) return
        localStorage.setItem('minutely.user', JSON.stringify({ name: user, color: '#2f5fd0' }))
      }, name)
      return context
    })
    for (const context of contexts) await context.close()
    expect(errors).toEqual([])
  },

  join: async ({ room, profile }, provide) => {
    await provide(async (name, { context, id = room } = {}) => {
      const page = await (context ?? (await profile(name))).newPage()
      const setOnline = await pluggable(page)
      await page.goto(`/t/${id}`)

      const transcript = page.getByRole('textbox', { name: '会議録の本文' })
      const status = page.locator('.status')
      await expect(transcript).toBeVisible()
      await expect(status).toHaveText(/保存済み|閲覧のみ/)
      return {
        page,
        transcript,
        status,
        setOnline,
        paragraph: (text) => transcript.locator('.segment-text', { hasText: text }),
        lines: () =>
          transcript.evaluate((element) =>
            [...element.querySelectorAll('.segment-text, h2')].map((block) => {
              const copy = block.cloneNode(true) as Element
              for (const caret of copy.querySelectorAll('.collaboration-carets__caret')) caret.remove()
              // ProseMirror puts invisible separators around carets.
              return (copy.textContent ?? '').replace(/[\u2060\uFEFF]/g, '')
            }),
          ),
      }
    })
  },
})

export { expect }
