import { expect, test } from '@playwright/test'
import { LINE_END } from './fixtures.ts'

test('the home page is in Japanese and leads to a transcript', async ({ page }) => {
  await page.goto('/')
  await expect(page).toHaveTitle('Minutely')
  await expect(page.locator('html')).toHaveAttribute('lang', 'ja')
  await expect(page.getByText('会議の文字起こし')).toBeVisible()
  await page.getByRole('link', { name: 'サンプルの会議録を開く' }).click()
  await expect(page.getByRole('heading', { level: 1, name: '新機能リリース定例会議' })).toBeVisible()
  await expect(page.getByRole('status')).toHaveText('オンライン')
})

test('switching to English keeps the transcript open and survives a reload', async ({ page }) => {
  await page.goto(`/t/${crypto.randomUUID()}`)
  const paragraph = page.locator('.segment-text').first()
  await paragraph.click()
  await page.keyboard.press(LINE_END)
  await page.keyboard.type('!!')

  await page.getByRole('button', { name: 'English' }).click()
  await expect(page.getByRole('status')).toHaveText('Online')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(paragraph).toContainText('!!')
  // The undo history is still there, so the editor was not rebuilt.
  await paragraph.click()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(paragraph).not.toContainText('!!')

  await page.reload()
  await expect(page.getByRole('textbox', { name: 'Transcript text' })).toBeVisible()
})

test('an address that cannot be a transcript shows a 404 page', async ({ page }) => {
  const response = await page.goto('/t/a.b')
  expect(response?.status()).toBe(404)
  await expect(page.getByText('ページが見つかりません。')).toBeVisible()
})
