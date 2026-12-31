import { test as base, expect, type Locator, type Page } from '@playwright/test'

/** On a Mac, Home and End scroll the page before they move the caret. */
const isMac = process.platform === 'darwin'
export const LINE_START = isMac ? 'Meta+ArrowLeft' : 'Home'
export const LINE_END = isMac ? 'Meta+ArrowRight' : 'End'

interface Person {
  page: Page
  transcript: Locator
  /** The paragraph that contains this text. */
  paragraph(text: string): Locator
  /** All the text, one line per paragraph or heading. */
  lines(): Promise<string[]>
}

interface Fixtures {
  room: string
  /** Opens the room in a separate browser profile, as another person. */
  join(name: string, prepare?: (page: Page) => Promise<void>): Promise<Person>
}

/**
 * Fails on any error in the browser console. That includes the one Yjs logs when
 * two copies of it are loaded, which would silently break syncing.
 */
export const test = base.extend<Fixtures>({
  room: async ({}, provide) => provide(`e2e-${crypto.randomUUID()}`),

  join: async ({ browser, room }, provide) => {
    const errors: string[] = []
    const contexts: { close(): Promise<void> }[] = []

    await provide(async (name, prepare) => {
      const context = await browser.newContext()
      contexts.push(context)
      const page = await context.newPage()
      page.on('pageerror', (error) => errors.push(`${name}: ${error.message}`))
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(`${name}: ${message.text()}`)
      })
      await page.addInitScript((user) => {
        localStorage.setItem('minutely.user', JSON.stringify({ name: user, color: '#2f5fd0' }))
      }, name)
      await prepare?.(page)
      await page.goto(`/t/${room}`)

      const transcript = page.getByRole('textbox', { name: '会議録の本文' })
      await expect(transcript).toBeVisible()
      return {
        page,
        transcript,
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

    for (const context of contexts) await context.close()
    expect(errors).toEqual([])
  },
})

export { expect }
