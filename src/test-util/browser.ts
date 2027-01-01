import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, type Browser, type FrameLocator, type Locator, type Page, type Route, type WebSocketRoute } from 'playwright-core'
import type { Message, Session } from './session.js'

// Far longer than anything takes, even on a busy CI machine.
const PATIENCE_MS = 15_000

/** A browser, or the reason there isn't one to skip the tests for. CI always has one. */
export async function launchBrowser(): Promise<{ browser?: Browser, skip: string | false }> {
  try {
    return { browser: await chromium.launch(), skip: false }
  } catch (err) {
    if (process.env.CI) throw err
    const [reason] = String(err).split('\n')
    return { skip: `no browser, which npx playwright-core install --only-shell chromium installs (${reason})` }
  }
}

/** Wait for a reading of the page to be as expected, and fail on the last one if it never is. */
export async function eventually<T>(read: () => Promise<T>, expected: T): Promise<void> {
  for (const end = Date.now() + PATIENCE_MS; ; await delay(25)) {
    const now = await read()
    try {
      return assert.deepEqual(now, expected)
    } catch (err) {
      if (Date.now() > end) throw err
    }
  }
}

/** Wait until exactly these texts are on show. */
export const shows = (locator: Locator, ...texts: string[]) => eventually(async () => {
  const found = await locator.filter({ visible: true }).allInnerTexts()
  return found.map(text => text.replace(/\s+/g, ' ').trim())
}, texts)

/** The row of a line of code, by its text. */
export const lineIn = (code: Locator | FrameLocator, text: string) =>
  code.locator(`xpath=.//tr[.//*[contains(@class, "d2h-code-line-ctn") and string() = "${text}"]]`)

/** The connection between a page and its server, to interfere with. */
export class Link {
  /** Takes each message from the server, and returns whether to pass it on. */
  passes: (message: Message) => boolean = () => true
  #route: WebSocketRoute | undefined
  #isCut = false

  connect(route: WebSocketRoute): void {
    if (this.#isCut) {
      void route.close()
      return
    }
    this.#route = route
    const server = route.connectToServer()
    server.onMessage(data => { if (this.passes(JSON.parse(data.toString()))) route.send(data) })
  }

  /** Give the page a message as if from the server. */
  send(message: Message): void {
    this.#route?.send(JSON.stringify(message))
  }

  /** Cut the page off until it's restored. The page tries again every two seconds. */
  async cut(): Promise<void> {
    this.#isCut = true
    await this.#route?.close()
  }

  restore(): void {
    this.#isCut = false
  }
}

/**
 * Open a session's review in a browser. The test fails if its code throws, or
 * asks for what the page may not load. Given a link, its connection goes through
 * that, and Playwright then can't see into a drawing.
 */
export async function browse(t: TestContext, browser: Browser, session: Session, link?: Link) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] })
  context.setDefaultTimeout(PATIENCE_MS)
  const problems: string[] = []
  t.after(async () => {
    if (!t.passed) t.diagnostic(`the page ended up showing:\n${await page.locator('body').innerText().catch(String)}`)
    await context.close()
    assert.deepEqual(problems, [])
  })

  const page = await context.newPage()
  page.on('pageerror', err => { problems.push(err.stack ?? err.message) })
  page.on('console', message => { if (/Content Security Policy/.test(message.text())) problems.push(message.text()) })
  if (link) await page.routeWebSocket(/./, route => { link.connect(route) })
  await page.goto(session.url())
  await page.locator('#loading-state').waitFor({ state: 'hidden' })

  const file = (path: string) => page.locator(`.mg-current .d2h-file-wrapper[data-path="${path}"]`)
  const line = (path: string, text: string) => lineIn(file(path), text)
  return {
    page, file, line,
    /** The text of each of a file's lines on show, marked as the diff marks it. */
    lines: (path: string) => file(path).locator('tr:has(.d2h-code-linenumber:not(.d2h-info))').evaluateAll(rows => rows.map(row => {
      const mark = row.querySelector('td.d2h-ins') ? '+' : row.querySelector('td.d2h-del') ? '-' : ' '
      return mark + row.querySelector('.d2h-code-line-ctn')!.textContent
    })),
    /** Open the box for a comment on a line, and return it. */
    async startComment(path: string, text: string): Promise<Locator> {
      await line(path, text).locator('.d2h-code-linenumber').click()
      return page.locator('.mg-current .comment-input-row')
    }
  }
}

export type { Locator, Page, Route }
