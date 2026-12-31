import { expect, LINE_END, test, type Person } from './fixtures.ts'

const RUNS = 20
const EDITS = 50
const SHORT = 'テストはいつから'
const SHORT_INDEX = 4

/** Each edit types a character that appears nowhere else, so that none can go missing unnoticed. */
const marksFrom = (first: string) =>
  Array.from({ length: EDITS }, (_, index) => String.fromCodePoint(first.codePointAt(0)! + index))
const HANGUL = marksFrom('가')
const CYRILLIC = marksFrom('А')

const textOf = async (person: Person) => (await person.lines())[SHORT_INDEX]!
const marksIn = (text: string) => [...text].filter((character) => /[\uAC00-\uD7A3\u0410-\u0450]/.test(character))

/** Puts the caret in the middle of the paragraph, as a click would. */
async function moveCaret(person: Person, share: number): Promise<void> {
  await person.transcript.evaluate(
    (element, [index, share]) => {
      const paragraph = element.querySelectorAll('.segment-text, h2')[index]!
      const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT)
      const nodes: Text[] = []
      while (walker.nextNode()) nodes.push(walker.currentNode as Text)
      const length = nodes.reduce((sum, node) => sum + node.length, 0)
      // Never at the very start, where Backspace would join two paragraphs.
      let offset = 1 + Math.floor(share * length)
      const target = nodes.find((node) => (offset <= node.length ? true : ((offset -= node.length), false)))!
      getSelection()!.setPosition(target, offset)
    },
    [SHORT_INDEX, share] as const,
  )
}

/** Fifty edits: four in five type a character, the others delete one. */
async function edit(person: Person, marks: string[]): Promise<void> {
  await person.paragraph(SHORT).click()
  for (const [index, mark] of marks.entries()) {
    await moveCaret(person, Math.random())
    if (index % 5 === 4) await person.page.keyboard.press('Backspace')
    else await person.page.keyboard.insertText(mark)
  }
}

for (let run = 1; run <= RUNS; run += 1) {
  test(`two people make ${EDITS} edits each to one paragraph offline, run ${run}`, async ({ join }) => {
    const [sato, tanaka] = await Promise.all([join('佐藤'), join('田中')])
    await Promise.all([sato.setOnline(false), tanaka.setOnline(false)])
    await Promise.all([edit(sato, HANGUL), edit(tanaka, CYRILLIC)])
    await expect(sato.status).toHaveText('オフライン')
    await expect(tanaka.status).toHaveText('オフライン')

    const offline = await Promise.all([textOf(sato), textOf(tanaka)])
    const typed = offline.flatMap(marksIn)
    expect(offline[0]).not.toMatch(/[А-я]/)
    expect(offline[1]).not.toMatch(/[가-힣]/)
    expect(typed.length).toBeGreaterThan(EDITS)

    const reconnected = performance.now()
    await Promise.all([sato.setOnline(true), tanaka.setOnline(true)])
    let texts = offline
    const isMerged = () => texts[0] === texts[1] && marksIn(texts[0]).length === typed.length
    while (!isMerged() && performance.now() - reconnected < 10_000) {
      texts = await Promise.all([textOf(sato), textOf(tanaka)])
    }
    const mergedAfter = performance.now() - reconnected

    expect(texts[0]).toBe(texts[1])
    expect(marksIn(texts[0]).sort()).toEqual(typed.sort())
    console.log(`merged ${mergedAfter.toFixed(0)} ms after reconnecting`)
    expect(mergedAfter).toBeLessThan(5_000)

    // And it is what the server saved, not only what these two see.
    await expect(sato.status).toHaveText('保存済み')
    await expect(tanaka.status).toHaveText('保存済み')
    expect(await textOf(await join('鈴木'))).toBe(texts[0])
  })
}

test('edits made offline survive closing the tab', async ({ join, profile }) => {
  const context = await profile('佐藤')
  const before = await join('佐藤', { context })
  await before.setOnline(false)
  await expect(before.status).toHaveText('オフライン')
  await expect(before.page.getByText('変更はこのブラウザに残り')).toBeVisible()
  await before.paragraph(SHORT).click()
  await before.page.keyboard.press(LINE_END)
  await before.page.keyboard.type('-offline')
  // Browsers write to this storage in the background, a few milliseconds behind the typing.
  await before.page.waitForTimeout(250)
  await before.page.close()

  const tanaka = await join('田中')
  expect(await textOf(tanaka)).not.toContain('-offline')
  await context.setOffline(false)
  await join('佐藤', { context })
  await expect.poll(() => textOf(tanaka)).toContain('-offline')
})
