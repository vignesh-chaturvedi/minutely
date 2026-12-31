import type { Page } from '@playwright/test'

/** One conversion: what the IME shows after each key, and what the person picks in the end. */
export interface Word {
  stages: string[]
  result: string
}

export const MEETING: Word = { stages: ['k', 'か', 'かい', 'かいg', 'かいぎ', '会議'], result: '会議' }
export const OF: Word = { stages: ['n', 'の'], result: 'の' }
export const DOCUMENTS: Word = {
  stages: ['s', 'し', 'しr', 'しry', 'しりょ', 'しりょう', '資料'],
  result: '資料',
}

/**
 * Types Japanese through Chromium's own composition commands, which send the page the
 * same events as a real IME. There is no candidate window, and it only works in Chromium.
 */
export class Ime {
  readonly #page: Page
  #send!: (method: 'key' | 'show' | 'insert', value: string) => Promise<void>

  private constructor(page: Page) {
    this.#page = page
  }

  static async open(page: Page): Promise<Ime> {
    const ime = new Ime(page)
    const client = await page.context().newCDPSession(page)
    ime.#send = async (method, value) => {
      if (method === 'insert') await client.send('Input.insertText', { text: value })
      else if (method === 'show') {
        const caret = value.length
        await client.send('Input.imeSetComposition', { text: value, selectionStart: caret, selectionEnd: caret })
      } else {
        // While an IME is at work, browsers report every key with the code 229.
        await client.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: value, windowsVirtualKeyCode: 229 })
      }
    }
    await page.evaluate(() => {
      window.compositions = []
      window.addEventListener('compositionend', () => {
        const { waiting } = window
        if (!waiting || document.querySelector('.transcript')!.textContent.includes(waiting.text)) return
        const ended = performance.now()
        const observer = new MutationObserver(() => {
          if (!document.querySelector('.transcript')!.textContent.includes(waiting.text)) return
          waiting.delayMs = performance.now() - ended
          observer.disconnect()
        })
        observer.observe(document.querySelector('.transcript')!, { subtree: true, childList: true, characterData: true })
      })
      const record = (event: CompositionEvent) => window.compositions.push(`${event.type}:${event.data}`)
      window.addEventListener('compositionstart', record, true)
      window.addEventListener('compositionend', record, true)
    })
    return ime
  }

  /** Presses one key, after which the IME shows this text. */
  async show(text: string, key = 'Process'): Promise<void> {
    await this.#send('key', key)
    await this.#send('show', text)
  }

  /** Presses a key that goes to the IME, and that the page should ignore. */
  press = (key: string): Promise<void> => this.#send('key', key)

  /** Goes through the stages of a word, and leaves the conversion open. */
  async start({ stages }: Word, pauseMs = 40): Promise<void> {
    for (const stage of stages) {
      await this.show(stage)
      await this.#page.waitForTimeout(pauseMs)
    }
  }

  /** Enter picks the conversion. */
  async confirm({ result }: Word): Promise<void> {
    await this.#send('key', 'Enter')
    await this.#send('insert', result)
  }

  /** Escape throws it away. */
  cancel = (): Promise<void> => this.show('', 'Escape')

  /** Measures how long after the next conversion this text appears, if it has not by then. */
  async watchFor(text: string): Promise<() => Promise<number | undefined>> {
    await this.#page.evaluate((text) => (window.waiting = { text }), text)
    return () => this.#page.evaluate(() => window.waiting?.delayMs)
  }

  /** What the page saw. An interrupted conversion starts more than once. */
  finished(): Promise<string[]> {
    return this.#page.evaluate(() => window.compositions)
  }
}

declare global {
  interface Window {
    compositions: string[]
    waiting?: { text: string; delayMs?: number }
  }
}
