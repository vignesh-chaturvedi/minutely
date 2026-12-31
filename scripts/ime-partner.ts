/**
 * The other person for docs/ime-check.md. Clicking into a second window ends a conversion,
 * so nobody can do both parts by hand. This edits one paragraph again and again, and always
 * puts it back, in a browser window that is never shown.
 */
import { chromium } from '@playwright/test'

const PARAGRAPH = 'ありがとうございます。'
const ADDED = 'はい、'
const PAUSE_MS = 500

const link = process.argv[2]
if (!link) throw new Error('Pass the link of a transcript: pnpm ime:partner http://localhost:3000/t/...')

const browser = await chromium.launch()
const page = await browser.newPage()
await page.addInitScript(() => {
  localStorage.setItem('minutely.user', JSON.stringify({ name: '田中', color: '#2f5fd0' }))
})
await page.goto(link)
const paragraph = page.locator('.segment-text', { hasText: PARAGRAPH }).first()
await paragraph.waitFor()

const press = async (key: string, times = 1) => {
  for (let i = 0; i < times; i += 1) await page.keyboard.press(key, { delay: 30 })
  await page.waitForTimeout(PAUSE_MS)
}

console.log('田中 types, splits the paragraph, joins it and deletes, about every five seconds. Stop with Ctrl-C.')
try {
  for (;;) {
    // The upper left corner is the start of the paragraph.
    await paragraph.click({ position: { x: 1, y: 8 } })
    await page.keyboard.type(ADDED, { delay: 100 })
    await press('ArrowRight', PARAGRAPH.length)
    await press('Enter')
    await press('Backspace')
    await press('ArrowLeft', PARAGRAPH.length)
    await press('Backspace', ADDED.length)
  }
} catch (error) {
  // Ctrl-C closes the browser first.
  if (browser.isConnected()) throw error
}
