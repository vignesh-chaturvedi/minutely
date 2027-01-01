import type { Page } from '@playwright/test'
import { expect, LINE_END, test } from './fixtures.ts'

const SHORT = 'テストはいつから'

/** Creates a transcript on the home page and returns its id. */
async function createSample(page: Page): Promise<string> {
  await page.goto('/')
  await page.getByRole('button', { name: 'サンプルの会議録を作る' }).click()
  await page.waitForURL(/\/t\//)
  return new URL(page.url()).pathname.split('/').at(-1)!
}

test('the owner decides what the link allows, and it applies at once', async ({ join, profile }) => {
  const context = await profile('佐藤')
  const id = await createSample(await context.newPage())
  const owner = await join('佐藤', { context, id })
  const guest = await join('田中', { id })
  await expect(guest.page.getByRole('button', { name: '共有' })).toHaveCount(0)

  const share = async (role: string) => {
    await owner.page.getByRole('button', { name: '共有' }).click()
    await owner.page.getByLabel('リンクを知っている人').selectOption({ label: role })
    await owner.page.keyboard.press('Escape')
  }
  await share('閲覧できる')
  await expect(guest.status).toHaveText('閲覧のみ')
  await expect(guest.transcript).toHaveAttribute('contenteditable', 'false')

  // Someone who can only read still sees what others type.
  await owner.paragraph(SHORT).click()
  await owner.page.keyboard.press(LINE_END)
  await owner.page.keyboard.type('-live')
  await expect(guest.paragraph(SHORT)).toContainText('-live')

  await share('編集できる')
  await expect(guest.status).toHaveText('保存済み')
  await guest.paragraph(SHORT).click()
  await guest.page.keyboard.press(LINE_END)
  await guest.page.keyboard.type('-guest')
  await expect(owner.paragraph(SHORT)).toContainText('-live-guest')

  await share('アクセスできない')
  await expect(guest.page.getByText('この会議録を開く権限がありません。')).toBeVisible()
  await expect(owner.status).toHaveText('保存済み')
  // The page does not ask for the recording either, which would log an error.
  await guest.page.reload()
  await expect(guest.page.getByText('この会議録を開く権限がありません。')).toBeVisible()
  await expect(guest.transcript).toHaveCount(0)
})

test('offline edits of someone who lost the right to edit do not linger on their page', async ({ join, profile }) => {
  const context = await profile('佐藤')
  const id = await createSample(await context.newPage())
  const owner = await join('佐藤', { context, id })
  const guest = await join('田中', { id })
  await guest.setOnline(false)
  await expect(guest.status).toHaveText('オフライン')
  await guest.paragraph(SHORT).click()
  await guest.page.keyboard.type('too-late')

  await owner.page.getByRole('button', { name: '共有' }).click()
  await owner.page.getByLabel('リンクを知っている人').selectOption({ label: '閲覧できる' })
  await guest.setOnline(true)

  await expect(guest.status).toHaveText('閲覧のみ')
  await expect(guest.page.getByText('保存前の変更は反映されませんでした')).toBeVisible()
  await expect.poll(() => guest.lines()).toEqual(await owner.lines())
  await guest.page.reload()
  await expect(guest.status).toHaveText('閲覧のみ')
  await expect(guest.transcript).toBeVisible()
  expect(await guest.lines()).toEqual(await owner.lines())
})

test('a guest who signs in keeps their transcripts, and finds them on another device', async ({ profile }) => {
  const email = `${crypto.randomUUID()}@example.com`
  const signIn = async (page: Page, isNew: boolean) => {
    const opened = page.waitForEvent('popup')
    await page.getByRole('button', { name: 'Googleでログイン' }).click()
    const popup = await opened
    // Its buttons do nothing until its scripts have arrived.
    await popup.waitForLoadState()
    if (isNew) {
      await popup.getByRole('button', { name: 'Add new account' }).click()
      // The fields of the emulator's page have no accessible names.
      await popup.locator('#email-input').fill(email)
      await popup.locator('#display-name-input').fill('佐藤 花子')
      await popup.getByRole('button', { name: 'Sign in with Google.com' }).click()
    } else {
      await popup.getByText(email).click()
    }
    await expect(page.getByText('佐藤 花子 としてログイン中')).toBeVisible()
  }

  const laptop = await (await profile('佐藤')).newPage()
  const id = await createSample(laptop)
  await laptop.goto('/')
  const own = (page: Page) => page.locator(`a[href="/t/${id}"]`)
  await expect(own(laptop)).toBeVisible()
  await signIn(laptop, true)
  await expect(own(laptop)).toBeVisible()

  const phone = await (await profile('佐藤')).newPage()
  await phone.goto('/')
  await expect(phone.getByRole('button', { name: 'サンプルの会議録を作る' })).toBeEnabled()
  await expect(own(phone)).toHaveCount(0)
  await signIn(phone, false)
  await expect(own(phone)).toBeVisible()

  await phone.getByRole('button', { name: 'ログアウト' }).click()
  await expect(phone.getByRole('button', { name: 'Googleでログイン' })).toBeVisible()
  await expect(own(phone)).toHaveCount(0)
})
