import { expect, test } from '@playwright/test'

test('the home page is served in Japanese', async ({ page }) => {
  await page.goto('/')
  await expect(page).toHaveTitle('Minutely')
  await expect(page.locator('html')).toHaveAttribute('lang', 'ja')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Minutely')
  await expect(page.getByText('会議の文字起こし')).toBeVisible()
})
