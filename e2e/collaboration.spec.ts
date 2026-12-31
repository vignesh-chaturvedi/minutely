import { expect, LINE_END, LINE_START, test } from './fixtures.ts'

/** A paragraph that fits on one line, and its place among the blocks. */
const SHORT = 'テストはいつから'
const SHORT_INDEX = 4

test('two people type in the same paragraph at once and end up with the same text', async ({ join }) => {
  const [sato, tanaka] = await Promise.all([join('佐藤'), join('田中')])
  await sato.paragraph(SHORT).click()
  await sato.page.keyboard.press(LINE_START)
  await tanaka.paragraph(SHORT).click()
  await tanaka.page.keyboard.press(LINE_END)

  await Promise.all([
    sato.page.keyboard.type('sato-types-here-', { delay: 30 }),
    tanaka.page.keyboard.type('-tanaka-types-here', { delay: 30 }),
  ])
  const typed = performance.now()
  let [ours, theirs] = await Promise.all([sato.lines(), tanaka.lines()])
  while (ours.join('\n') !== theirs.join('\n') && performance.now() - typed < 5_000) {
    ;[ours, theirs] = await Promise.all([sato.lines(), tanaka.lines()])
  }
  const matchedAfter = performance.now() - typed

  expect(ours).toEqual(theirs)
  expect(ours[SHORT_INDEX]).toMatch(/^sato-types-here-ありがとう.*-tanaka-types-here$/)
  console.log(`texts matched ${matchedAfter.toFixed(0)} ms after the last key`)
  expect(matchedAfter).toBeLessThan(1_000)
})

test('carets carry names, and leave with the person', async ({ join }) => {
  const sato = await join('佐藤')
  const tanaka = await join('田中')
  await expect(sato.page.getByRole('list', { name: '参加者 2人' })).toBeVisible()

  await tanaka.paragraph(SHORT).click()
  const caret = sato.transcript.locator('.collaboration-carets__label')
  await expect(caret).toHaveText('田中')

  await tanaka.page.getByLabel('表示名').fill('鈴木')
  await tanaka.page.getByLabel('表示名').press('Enter')
  await tanaka.paragraph(SHORT).click()
  await expect(caret).toHaveText('鈴木')

  await tanaka.page.close()
  await expect(caret).toHaveCount(0)
  await expect(sato.page.getByRole('list', { name: '参加者 1人' })).toBeVisible()
})

test('Enter splits a paragraph for the same speaker, and Enter again starts a section', async ({ join }) => {
  const [sato, tanaka] = await Promise.all([join('佐藤'), join('田中')])
  const before = await tanaka.lines()
  await sato.paragraph('では、私が水曜日までに').click()
  await sato.page.keyboard.press(LINE_END)
  await sato.page.keyboard.press('Enter')
  await sato.page.keyboard.type('memo')

  const added = tanaka.transcript.locator('.segment', { hasText: 'memo' })
  await expect(added.locator('.speaker')).toHaveText('鈴木')
  await expect(added.locator('time')).toHaveCount(0)

  await sato.page.keyboard.press('Enter')
  await sato.page.keyboard.press('Enter')
  await sato.page.keyboard.type('Next topic')
  await expect(tanaka.transcript.getByRole('heading', { name: 'Next topic' })).toBeVisible()

  for (let i = 0; i < 3; i += 1) await sato.page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => tanaka.lines()).toEqual(before)
})

test('edits made without a connection arrive when it returns', async ({ join }) => {
  let cut: (() => Promise<unknown>) | undefined
  let isBlocked = false
  const sato = await join('佐藤', (page) =>
    page.routeWebSocket(/\/rooms\//, (socket) => {
      if (isBlocked) return void socket.close({ code: 1001 })
      const server = socket.connectToServer()
      cut = () => Promise.all([socket.close({ code: 1001 }), server.close()])
    }),
  )
  const tanaka = await join('田中')

  isBlocked = true
  await cut!()
  await expect(sato.page.getByRole('status')).toHaveText('オフライン')
  await expect(sato.page.getByText('編集を続けられます')).toBeVisible()
  await expect(tanaka.page.getByRole('list', { name: '参加者 1人' })).toBeVisible()

  await sato.paragraph(SHORT).click()
  await sato.page.keyboard.press(LINE_START)
  await sato.page.keyboard.type('offline-')
  await tanaka.paragraph(SHORT).click()
  await tanaka.page.keyboard.press(LINE_END)
  await tanaka.page.keyboard.type('-online')
  await expect(tanaka.paragraph(SHORT)).not.toContainText('offline-')

  isBlocked = false
  await expect(sato.page.getByRole('status')).toHaveText('オンライン', { timeout: 15_000 })
  for (const person of [sato, tanaka]) {
    await expect.poll(async () => (await person.lines())[SHORT_INDEX]).toMatch(/^offline-ありがとう.*-online$/)
  }
})

test('a page with an old schema stops editing and offers a reload', async ({ join }) => {
  let refuse: (() => Promise<void>) | undefined
  const sato = await join('佐藤', (page) =>
    page.routeWebSocket(/\/rooms\//, (socket) => {
      socket.connectToServer()
      refuse = () => socket.close({ code: 4426 })
    }),
  )
  await refuse!()
  await expect(sato.page.getByRole('status')).toHaveText('同期停止')
  await expect(sato.page.getByText('古いバージョンです')).toBeVisible()
  await expect(sato.page.getByRole('button', { name: '再読み込み' })).toBeVisible()
  await expect(sato.transcript).toHaveAttribute('contenteditable', 'false')
})

test('loading Yjs twice would be noticed', async ({ page }) => {
  // Yjs leaves this mark when it loads. Finding it already there means a second copy.
  await page.addInitScript(() => Object.assign(globalThis, { '__ $YJS$ __': true }))
  const warning = page.waitForEvent('console', (message) => message.text().includes('Yjs was already imported'))
  await page.goto('/t/duplicate')
  expect((await warning).type()).toBe('error')
})
