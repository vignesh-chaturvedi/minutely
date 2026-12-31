import { DOCUMENTS, Ime, MEETING, OF, type Word } from './ime.ts'
import { expect, LINE_END, test, type Person } from './fixtures.ts'

const GREETING = 'ありがとうございます。'
const QUESTION = 'テストはいつから始められそうですか。'
const PHRASE = [MEETING, OF, DOCUMENTS]

const TEXT = GREETING + QUESTION

interface Scene {
  sato: Person
  tanaka: Person
  ime: Ime
  /** Where 田中 edits: a random place in the paragraph. */
  place: number
  /** 田中 clicks there and does something, at a random moment while 佐藤 types. */
  meanwhile(action: () => Promise<unknown>): Promise<void>
}

/** The same random numbers every time, but different ones for each repetition. */
function seeded(seed: number): () => number {
  let state = (seed + 1) * 0x9e3779b9
  return () => {
    state = Math.imul(state ^ (state >>> 15), 0x85ebca6b)
    state = Math.imul(state ^ (state >>> 13), 0xc2b2ae35)
    return ((state ^= state >>> 16) >>> 0) / 2 ** 32
  }
}

/** 佐藤 writes at the end of a paragraph that 田中 is about to edit. */
async function open(join: (name: string) => Promise<Person>, place?: number): Promise<Scene> {
  const random = seeded(test.info().repeatEachIndex)
  const [sato, tanaka] = await Promise.all([join('佐藤'), join('田中')])
  await sato.paragraph(QUESTION).click()
  await sato.page.keyboard.press(LINE_END)
  const scene = { sato, tanaka, ime: await Ime.open(sato.page), place: place ?? Math.floor(random() * TEXT.length) }
  return {
    ...scene,
    async meanwhile(action) {
      await tanaka.page.waitForTimeout(random() * 200)
      await tanaka.placeCaret(QUESTION, scene.place)
      await action()
    },
  }
}

/** The paragraph after something was typed where 田中 is. */
const withInsert = ({ place }: Scene, text: string) => TEXT.slice(0, place) + text + TEXT.slice(place)

/** Both see these lines in place of the paragraph, and each word was one unbroken conversion. */
async function expectResult({ sato, tanaka, ime }: Scene, lines: string[], words: Word[]) {
  const nearby = async (person: Person) => (await person.lines()).slice(4, 4 + lines.length)
  await expect.poll(() => nearby(sato), { timeout: 2_000 }).toEqual(lines)
  await expect.poll(() => nearby(tanaka), { timeout: 2_000 }).toEqual(lines)
  expect(await sato.lines()).toEqual(await tanaka.lines())
  expect(await ime.finished()).toEqual(
    words.flatMap(({ result }) => ['compositionstart:', `compositionend:${result}`]),
  )
}

/** For the benchmark, which collects these. */
function report(delayMs: number | undefined): void {
  if (delayMs !== undefined) test.info().annotations.push({ type: 'delayMs', description: delayMs.toFixed(1) })
}

const type = ({ page }: Person, text: string) => page.keyboard.type(text, { delay: 25 })

async function typePhrase(ime: Ime): Promise<void> {
  for (const word of PHRASE) {
    await ime.start(word)
    await ime.confirm(word)
  }
}

test('the other person types earlier in the paragraph', { tag: '@scenario' }, async ({ join }) => {
  const scene = await open(join)
  await Promise.all([typePhrase(scene.ime), scene.meanwhile(() => type(scene.tanaka, 'typed at once'))])
  await expectResult(scene, [`${withInsert(scene, 'typed at once')}会議の資料`], PHRASE)
})

test('the other person deletes earlier in the paragraph', { tag: '@scenario' }, async ({ join }) => {
  const scene = await open(join)
  const count = Math.min(5, scene.place)
  const remove = async () => {
    for (let i = 0; i < count; i += 1) await scene.tanaka.page.keyboard.press('Backspace', { delay: 40 })
  }
  await Promise.all([typePhrase(scene.ime), scene.meanwhile(remove)])
  const left = TEXT.slice(0, scene.place - count) + TEXT.slice(scene.place)
  await expectResult(scene, [`${left}会議の資料`], PHRASE)
})

test('the other person splits the paragraph', { tag: '@scenario' }, async ({ join }) => {
  const scene = await open(join, GREETING.length)
  await Promise.all([scene.ime.start(MEETING), scene.meanwhile(() => scene.tanaka.page.keyboard.press('Enter'))])
  await scene.sato.page.waitForTimeout(100)
  await scene.ime.confirm(MEETING)
  await expectResult(scene, [GREETING, `${QUESTION}会議`], [MEETING])
})

test('the other person moves their caret through the paragraph', { tag: '@scenario' }, async ({ join }) => {
  const scene = await open(join)
  const move = async () => {
    for (let i = 0; i < 20; i += 1) await scene.tanaka.page.keyboard.press('ArrowLeft', { delay: 25 })
  }
  await Promise.all([typePhrase(scene.ime), scene.meanwhile(move)])
  await expectResult(scene, [`${TEXT}会議の資料`], PHRASE)
})

test('the conversion stays open for five seconds', { tag: '@scenario' }, async ({ join }) => {
  const scene = await open(join)
  await scene.ime.start(MEETING)
  await Promise.all([
    scene.meanwhile(() => type(scene.tanaka, 'while you think')),
    scene.sato.page.waitForTimeout(5_000),
  ])
  const delay = await scene.ime.watchFor('while you think')
  // Going through the candidates changes the text again.
  await scene.ime.show('懐疑')
  await scene.ime.show('会議')
  await scene.ime.confirm(MEETING)
  await expectResult(scene, [`${withInsert(scene, 'while you think')}会議`], [MEETING])
  report(await delay())
})

test('the connection drops and returns during the conversion', { tag: '@scenario' }, async ({ join }) => {
  const scene = await open(join)
  await scene.ime.start(OF)
  await scene.sato.setOnline(false)
  await scene.ime.show('のか')
  await scene.meanwhile(() => type(scene.tanaka, 'while away'))
  await scene.sato.setOnline(true)
  await scene.sato.page.waitForTimeout(300)
  await scene.ime.show('の会議')
  const word = { stages: [], result: 'の会議' }
  const delay = await scene.ime.watchFor('while away')
  await scene.ime.confirm(word)
  await expectResult(scene, [`${withInsert(scene, 'while away')}の会議`], [word])
  report(await delay())
})

test('Backspace makes the conversion shorter', { tag: '@scenario' }, async ({ join }) => {
  const scene = await open(join)
  const shorten = async () => {
    await scene.ime.start({ stages: ['か', 'かい', 'かいぎ', 'かいぎの'], result: '' })
    await scene.ime.show('かいぎ', 'Backspace')
    await scene.sato.page.waitForTimeout(60)
    await scene.ime.show('かい', 'Backspace')
    await scene.sato.page.waitForTimeout(60)
    await scene.ime.show('かいぎ')
    await scene.ime.confirm(MEETING)
  }
  await Promise.all([shorten(), scene.meanwhile(() => type(scene.tanaka, 'at once'))])
  await expectResult(scene, [`${withInsert(scene, 'at once')}会議`], [MEETING])
})

test('Enter confirms the conversion and does not split the paragraph', { tag: '@scenario' }, async ({ join }) => {
  const scene = await open(join)
  const before = (await scene.sato.lines()).length
  await Promise.all([typePhrase(scene.ime), scene.meanwhile(() => type(scene.tanaka, 'at once'))])
  await expectResult(scene, [`${withInsert(scene, 'at once')}会議の資料`], PHRASE)
  expect(await scene.sato.lines()).toHaveLength(before)
  // The next Enter is an ordinary one.
  await scene.sato.page.keyboard.press('Enter')
  await expect.poll(async () => (await scene.tanaka.lines()).length).toBe(before + 1)
})

test('Escape cancels the conversion and leaves nothing behind', { tag: '@scenario' }, async ({ join }) => {
  const scene = await open(join)
  const cancel = async () => {
    await scene.ime.start(MEETING)
    await scene.ime.cancel()
  }
  await Promise.all([cancel(), scene.meanwhile(() => type(scene.tanaka, 'at once'))])
  await expectResult(scene, [withInsert(scene, 'at once')], [{ stages: [], result: '' }])
})

test('a conversion starts in an empty paragraph', { tag: '@scenario' }, async ({ join }) => {
  const scene = await open(join)
  await scene.sato.page.keyboard.press('Enter')
  await Promise.all([typePhrase(scene.ime), scene.meanwhile(() => type(scene.tanaka, 'at once'))])
  await expectResult(scene, [withInsert(scene, 'at once'), '会議の資料'], PHRASE)
})

test('both write in the same empty paragraph', { tag: '@scenario' }, async ({ join }) => {
  const scene = await open(join, TEXT.length)
  const before = await scene.tanaka.lines()
  await scene.sato.page.keyboard.press('Enter')
  await expect.poll(async () => (await scene.tanaka.lines()).length).toBe(before.length + 1)
  const typeBelow = async () => {
    await scene.tanaka.page.keyboard.press('ArrowRight')
    await type(scene.tanaka, 'same place')
  }
  await Promise.all([typePhrase(scene.ime), scene.meanwhile(typeBelow)])
  // Neither was first, so either order is right. Mixed letters are not.
  const line = async () => (await scene.sato.lines())[5]
  await expect.poll(line, { timeout: 2_000 }).toMatch(/^(same place会議の資料|会議の資料same place)$/)
  await expectResult(scene, [TEXT, (await line())!], PHRASE)
})

test('the other person joins the paragraph to the one above', { tag: '@scenario' }, async ({ join }) => {
  const scene = await open(join, 0)
  const above = (await scene.sato.lines())[3]!
  await Promise.all([scene.ime.start(MEETING), scene.meanwhile(() => scene.tanaka.page.keyboard.press('Backspace'))])
  await scene.sato.page.waitForTimeout(100)
  await scene.ime.confirm(MEETING)
  await expect.poll(async () => (await scene.sato.lines())[3], { timeout: 2_000 }).toBe(`${above}${TEXT}会議`)
  await expect.poll(() => scene.tanaka.lines(), { timeout: 2_000 }).toEqual(await scene.sato.lines())
  expect(await scene.ime.finished()).toEqual(['compositionstart:', 'compositionend:会議'])
})

test('others are not held back for good if the end of a conversion is never reported', async ({ join }) => {
  const [sato, tanaka] = await Promise.all([join('佐藤'), join('田中')])
  await sato.paragraph(QUESTION).click()
  await sato.page.keyboard.press(LINE_END)
  await sato.transcript.dispatchEvent('compositionstart')
  await tanaka.placeCaret(QUESTION, 0)
  await type(tanaka, 'hello ')
  await sato.page.waitForTimeout(200)
  expect(await sato.lines()).not.toEqual(await tanaka.lines())
  await type(sato, '!')
  await expect(sato.paragraph(QUESTION)).toContainText('hello ')
  await expect(tanaka.paragraph(QUESTION)).toContainText('!')
})

test('the Enter that confirms a name does not leave the name field', async ({ join }) => {
  const { page } = await join('佐藤')
  const field = page.getByLabel('表示名')
  await field.fill('')
  const ime = await Ime.open(page)
  await ime.start({ stages: ['すずき', '鈴木'], result: '鈴木' })
  await ime.confirm({ stages: [], result: '鈴木' })
  await expect(field).toBeFocused()
  // Safari sends this key only after the conversion has ended.
  await ime.press('Enter')
  await expect(field).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(field).not.toBeFocused()
  await expect(page.getByRole('list', { name: '参加者 1人' })).toContainText('鈴木')
})
