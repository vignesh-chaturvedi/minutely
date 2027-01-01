import type { Locator, Page } from '@playwright/test'
import { createFromRecording, guestToken, toneRecording } from '../apps/sync/src/testing.ts'
import { sampleWords } from '../apps/sync/src/transcription/fixture.ts'
import { expect, test } from './fixtures.ts'

/** The text that is marked as the current word. */
const marked = (page: Page) =>
  page.evaluate(() => {
    const [range] = CSS.highlights.get('current-word') ?? []
    const text = (range as Range | undefined)?.cloneContents()
    // The style sheet leaves out the names on the carets.
    for (const caret of text?.querySelectorAll('.collaboration-carets__caret') ?? []) caret.remove()
    return (text?.textContent ?? '').replace(/[\u2060\uFEFF]/g, '')
  })

const player = (page: Page) => page.getByRole('region', { name: '録音の再生' })

const secondsOf = (page: Page) => page.locator('audio').evaluate((audio: HTMLAudioElement) => audio.currentTime)

/** Clicks the middle of a letter, as a person would. */
async function clickLetter(paragraph: Locator, text: string): Promise<void> {
  await paragraph.scrollIntoViewIfNeeded()
  const { x, y } = await paragraph.evaluate((element, text) => {
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    for (let node = texts.nextNode() as Text | null; node; node = texts.nextNode() as Text | null) {
      const index = node.data.indexOf(text)
      if (index < 0) continue
      const range = new Range()
      range.setStart(node, index)
      range.setEnd(node, index + 1)
      const box = range.getBoundingClientRect()
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }
    throw new Error(`there is no ${text}`)
  }, text)
  await paragraph.page().mouse.click(x, y)
}

test('an uploaded recording becomes a transcript with speakers that plays from any word', async ({ profile }) => {
  const page = await (await profile('佐藤')).newPage()
  await page.goto('/')
  const button = page.getByRole('button', { name: '録音をアップロード' })
  await expect(button).toBeEnabled()
  const choosing = page.waitForEvent('filechooser')
  await button.click()
  await (await choosing).setFiles({ name: '定例会議 5月.wav', mimeType: 'audio/wav', buffer: toneRecording() })

  await expect(page.getByText('文字起こしをしています')).toBeVisible()
  await expect(page.getByRole('heading', { name: '定例会議 5月' })).toBeVisible()
  await expect(player(page)).toBeVisible()
  await expect(page.locator('.speaker')).toHaveCount(10)
  await expect(page.locator('.speaker').first()).toHaveText('話者1')

  // 21 seconds into the meeting, in the fourth paragraph.
  await clickLetter(page.locator('.segment-text').nth(3), 'テスト')
  await expect.poll(() => marked(page)).toBe('テスト')
  expect(await secondsOf(page)).toBeGreaterThan(23)
  expect(await secondsOf(page)).toBeLessThan(25)
  await expect(player(page).getByRole('button', { name: '再生' })).toBeVisible()

  await page.goto('/')
  await expect(page.getByRole('link', { name: /定例会議 5月.*1:03/ })).toBeVisible()
})

test('playing marks each word in time, without touching the page or the editor', async ({ join, recordedRoom }) => {
  // The benchmark plays for a minute.
  const seconds = Number(process.env.PLAYBACK_SECONDS ?? 6)
  test.setTimeout((seconds + 30) * 1_000)
  const { page, transcript } = await join('佐藤', { id: recordedRoom })
  await expect(player(page)).toBeVisible()
  await transcript.evaluate((element) => {
    const seen = { transactions: 0, mutations: 0, marks: [] as { text: string; ms: number }[] }
    Object.assign(window, { seen })
    const { editor } = element as unknown as { editor: { on(event: string, listener: () => void): void } }
    editor.on('transaction', () => (seen.transactions += 1))
    const observer = new MutationObserver((records) => (seen.mutations += records.length))
    observer.observe(element, { subtree: true, childList: true, characterData: true, attributes: true })

    const audio = document.querySelector('audio')!
    const set = CSS.highlights.set.bind(CSS.highlights)
    CSS.highlights.set = (name, highlight) => {
      seen.marks.push({ text: [...highlight].join(''), ms: audio.currentTime * 1_000 })
      return set(name, highlight)
    }
  })

  await player(page).getByRole('button', { name: '再生' }).click()
  await page.waitForTimeout(seconds * 1_000)
  await player(page).getByRole('button', { name: '一時停止' }).click()
  const { transactions, mutations, marks } = await page.evaluate(
    () =>
      (window as unknown as { seen: { transactions: number; mutations: number; marks: { text: string; ms: number }[] } }).seen,
  )
  expect({ transactions, mutations }).toEqual({ transactions: 0, mutations: 0 })

  // Every word was marked, in order, and soon after it began.
  const spoken = sampleWords().slice(0, marks.length)
  expect(spoken.length).toBeGreaterThan(seconds)
  expect(marks.map(({ text }) => text)).toEqual(spoken.map(({ text }) => text))
  const delays = marks.map(({ ms }, index) => ms - spoken[index]!.startMs)
  expect(Math.min(...delays)).toBeGreaterThanOrEqual(0)
  test.info().annotations.push({ type: 'playback', description: JSON.stringify({ transactions, mutations, delays }) })
})

test('the keyboard controls the recording while typing', async ({ join, recordedRoom }) => {
  const sato = await join('佐藤', { id: recordedRoom })
  const { page } = sato
  await expect(player(page)).toBeVisible()
  await sato.placeCaret('テストはいつから', 3)
  const before = await sato.lines()
  await page.locator('audio').evaluate((audio: HTMLAudioElement) => (audio.currentTime = 20))

  await page.keyboard.press('Alt+KeyL')
  expect(await secondsOf(page)).toBe(25)
  await page.keyboard.press('Alt+KeyJ')
  await page.keyboard.press('Alt+KeyJ')
  expect(await secondsOf(page)).toBe(15)
  await page.keyboard.press('Alt+KeyK')
  await expect(player(page).getByRole('button', { name: '一時停止' })).toBeVisible()
  await page.keyboard.press('Alt+KeyK')
  await expect(player(page).getByRole('button', { name: '再生' })).toBeVisible()
  expect(await sato.lines()).toEqual(before)
  await page.keyboard.type('!')
  await expect(sato.paragraph('テス')).toContainText('!')
})

test('words keep their times after corrections, splits and joins', async ({ join, recordedRoom }) => {
  const sato = await join('佐藤', { id: recordedRoom })
  const { page, paragraph } = sato
  await expect(player(page)).toBeVisible()
  await sato.placeCaret('録音データを', 0)
  await page.keyboard.type('ええと、')
  await sato.placeCaret('録音データを', '木曜日の午前中から始めたいです。'.length + 4)
  await page.keyboard.press('Enter')
  await sato.placeCaret('木曜日の午前中', 0)
  await page.keyboard.press('Backspace')
  await expect(paragraph('始められそうですか')).toContainText('木曜日の午前中')

  await clickLetter(paragraph('木曜日の午前中'), '木曜日')
  await expect.poll(() => secondsOf(page)).toBe(27)
  await expect.poll(() => marked(page)).toBe('木曜日')
  await clickLetter(paragraph('録音データを'), '録音')
  await expect.poll(() => marked(page)).toBe('録音')
  expect(await secondsOf(page)).toBeGreaterThan(29)
  expect(await secondsOf(page)).toBeLessThan(32)

  // Someone edits the same paragraph, and the mark stays on its word.
  const tanaka = await join('田中', { id: recordedRoom })
  await tanaka.placeCaret('録音データを', 0)
  await tanaka.page.keyboard.type('では、')
  await expect(paragraph('録音データを')).toContainText('では、')
  expect(await marked(page)).toBe('録音')

  // The label of a paragraph plays it from the start.
  await page.getByRole('button', { name: '0:39 から再生' }).click()
  await expect(player(page).getByRole('button', { name: '一時停止' })).toBeVisible()
  expect(await secondsOf(page)).toBeGreaterThanOrEqual(39)
  expect(await secondsOf(page)).toBeLessThan(41)
})

test('renaming a speaker changes every paragraph for everyone, and one paragraph can get another', async ({
  join,
  recordedRoom,
}) => {
  const sato = await join('佐藤', { id: recordedRoom })
  const tanaka = await join('田中', { id: recordedRoom })
  const names = (page: Page) => page.locator('.speaker').allTextContents()
  const before = ['話者1', '話者2', '話者3', '話者1', '話者2', '話者3', '話者1', '話者2', '話者3', '話者1']
  expect(await names(sato.page)).toEqual(before)

  await sato.page.getByRole('button', { name: '話者 話者2 を変更' }).first().click()
  const menu = sato.page.getByRole('dialog', { name: '話者の変更' })
  await expect(menu.getByLabel('話者の名前')).toBeFocused()
  await menu.getByLabel('話者の名前').fill('高橋')
  await sato.page.keyboard.press('Enter')
  await expect(menu).toBeHidden()
  const renamed = before.map((name) => (name === '話者2' ? '高橋' : name))
  await expect.poll(() => names(tanaka.page)).toEqual(renamed)

  await tanaka.page.getByRole('button', { name: '話者 話者1 を変更' }).first().click()
  await tanaka.page.getByRole('dialog').getByRole('button', { name: '高橋' }).click()
  await expect.poll(() => names(sato.page)).toEqual(['高橋', ...renamed.slice(1)])

  await sato.page.getByRole('button', { name: '話者 話者3 を変更' }).first().click()
  await menu.getByRole('button', { name: '新しい話者' }).click()
  await expect.poll(() => names(tanaka.page)).toEqual(['高橋', '高橋', '新しい話者 4', ...renamed.slice(3)])

  // Giving a paragraph to someone is an edit of the text, so it can be undone.
  await sato.paragraph('テストはいつから').click()
  await sato.page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => names(tanaka.page)).toEqual(['高橋', ...renamed.slice(1)])
})

test('viewers can play the recording, but not change the speakers', async ({ join }) => {
  const server = process.env.E2E_SYNC_SERVER!
  const token = await guestToken()
  const id = await createFromRecording(server, token)
  await fetch(`${server}/transcripts/${id}`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ linkRole: 'view' }),
  })
  const { page, paragraph } = await join('見学者', { id })
  await expect(page.locator('.speaker')).toHaveCount(10)
  await expect(page.getByRole('button', { name: /^話者 .* を変更/ })).toHaveCount(0)
  await expect(player(page)).toBeVisible()
  await clickLetter(paragraph('テストはいつから'), 'テスト')
  await expect.poll(() => marked(page)).toBe('テスト')
})

test('an expired link to the audio is replaced, and the position stays', async ({ profile, recordedRoom }) => {
  const context = await profile('佐藤')
  let isExpired = false
  await context.route(/\/audio\//, (route) => (isExpired ? route.fulfill({ status: 200, body: '' }) : route.continue()))
  const page = await context.newPage()
  await page.goto(`/t/${recordedRoom}`)
  await expect(player(page)).toBeVisible()
  await page.locator('audio').evaluate((audio: HTMLAudioElement) => (audio.currentTime = 12))

  isExpired = true
  // What the browser does when it asks for the next part of a long recording.
  await page.locator('audio').evaluate((audio: HTMLAudioElement) => audio.dispatchEvent(new Event('error')))
  await expect(page.getByText('録音を読み込めませんでした。')).toBeVisible()
  isExpired = false
  await player(page).getByRole('button', { name: 'もう一度試す' }).click()
  await expect(page.getByText('録音を読み込めませんでした。')).toBeHidden()
  await expect.poll(() => secondsOf(page)).toBe(12)
})

test('a failed transcription says why, and the owner can start it again', async ({ profile }) => {
  const page = await (await profile('佐藤')).newPage()
  const info = { title: '録音した会議', status: 'failed', problem: 'quota', elapsedMs: 0, audioUrl: null }
  await page.route(/\/recording$/, (route) => route.fulfill({ json: { recording: info } }))
  await page.route(/\/retry$/, (route) => {
    Object.assign(info, { status: 'transcribing', problem: null })
    return route.fulfill({ json: {} })
  })
  // The server says who this is, but the text is missing, as it is before a transcription has worked.
  await page.routeWebSocket(/\/rooms\//, (socket) => {
    const server = socket.connectToServer()
    const isAboutTheText = (message: string | Buffer) => typeof message === 'string' || message[0] === 0
    server.onMessage((message) => {
      if (!isAboutTheText(message)) socket.send(message)
    })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'サンプルの会議録を作る' }).click()

  await expect(page.getByText('文字起こしサービスの利用枠を使い切りました')).toBeVisible()
  await expect(page.getByRole('heading', { name: '録音した会議' })).toBeVisible()
  await page.getByRole('button', { name: 'もう一度試す' }).click()
  await expect(page.getByText('文字起こしをしています')).toBeVisible()
})

test('a file that is not a recording is refused before it is sent', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('button', { name: '録音をアップロード' })).toBeEnabled()
  const input = page.locator('input[type=file]')
  await input.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') })
  await expect(page.getByRole('alert').filter({ hasText: '音声または動画' })).toBeVisible()
})
