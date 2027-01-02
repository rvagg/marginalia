import assert from 'node:assert/strict'
import { mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, describe, test, type TestContext } from 'node:test'
import { browse, eventually, launchBrowser, lineIn, Link, shows, type Locator, type Page, type Route } from './test-util/browser.js'
import { openSession, type Message, type Session } from './test-util/session.js'

// What the reviewer can count on, from the real page in a browser.

const CHANNEL = 'notifications/claude/channel'
const LONG = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`)

const { browser, skip } = await launchBrowser()

/** A review of a change to line 2 of a.ts, and to whatever `change` makes, open in the browser. */
async function review(t: TestContext, { change, link, ...options }: Parameters<typeof openSession>[1] & { change?: (session: Session) => Promise<void>, link?: Link } = {}) {
  const session = await openSession(t, options)
  await session.write('a.ts', 'one\n2\nthree\n')
  await change?.(session)
  await session.start({ title: 'Counting' })
  return { ...session, ...await browse(t, browser!, session, link) }
}

/** Adds long.ts, committed with 60 lines, its line 30 changed. */
async function addLongFile({ write, git }: Session): Promise<void> {
  await write('long.ts', LONG.join('\n') + '\n')
  git('add', 'long.ts')
  git('commit', '-q', '-m', 'add long')
  await write('long.ts', LONG.with(29, 'LINE 30').join('\n') + '\n')
}

const send = (box: Locator) => box.getByRole('button', { name: /^(Comment|Reply)$/ }).click()

/** Write a comment in a box, send it, and return what the agent is told. */
async function say(agent: Session['agent'], box: Locator, text: string) {
  await box.locator('textarea').fill(text)
  await send(box)
  return agent.next(CHANNEL)
}

const answer = (agent: Session['agent'], { meta }: Record<string, any>, text: string, ephemeral = false) =>
  agent.call('reply', { thread_id: meta.thread_id, message_id: meta.message_id, text, ephemeral })

/** What the page copied. Windows puts its own line endings on the clipboard. */
const copied = (page: Page) => page.evaluate(async () => (await navigator.clipboard.readText()).replaceAll('\r\n', '\n'))

/** Wait until the status is well. A slow machine says how often it looks too. */
/** The folder that the line under the tabs names, and what else it says. */
async function whereIs(page: Page): Promise<string[]> {
  const dir = await page.locator('.mg-where-dir').getAttribute('title')
  const rest = await page.locator('#where > :not(.mg-where-dir)').filter({ visible: true }).allInnerTexts()
  return [await realpath(dir!), rest.join(' ').replace(/\s+/g, ' ').trim()]
}

const isWatching = (page: Page) => page.locator('#status:not(.mg-status-alert)').getByText('watching').waitFor()

/**
 * Show the reviewer a diff that marginalia began after all that happened so far.
 * The first edit may be in one that it had already begun.
 */
async function showNextDiff({ write, line }: Awaited<ReturnType<typeof review>>): Promise<void> {
  for (const text of ['b', 'c']) {
    await write('b.ts', `${text}\n`)
    await line('b.ts', text).waitFor()
  }
}

describe('the page', { skip, concurrency: 4 }, () => {
  after(() => browser?.close())

  test('it shows the changes, and a tree of their files', async t => {
    const { page, lines, file } = await review(t, {
      change: async ({ dir, write, git }) => {
        await write('old.ts', 'gone\n')
        git('add', 'old.ts')
        git('commit', '-q', '-m', 'add old')
        await rm(join(dir, 'old.ts'))
        await write('a.ts', '1\n2\nthree\n')
        await write('new.ts', 'hello\n')
      }
    })
    const tree = page.locator('#tree-list .mg-tree-row')
    await shows(tree, 'a.ts', 'new.ts', 'old.ts')
    assert.deepEqual(await page.locator('.mg-tree-status').evaluateAll(els => els.map(el => (el as HTMLElement).title)), ['Modified', 'Added', 'Deleted'])
    // A run's deletions come before its additions.
    await eventually(() => lines('a.ts'), ['-one', '-two', '+1', '+2', ' three'])
    assert.equal(await page.title(), 'Counting \u00b7 marginalia')
    await shows(file('a.ts').locator('.mg-diffstat'), '+2 -2')
    await isWatching(page)

    await page.locator('#tree-filter').fill('new')
    await shows(tree, 'new.ts')
    await page.locator('#tree-filter').press('Escape')
    await tree.getByText('old.ts').click()
    await shows(page.locator('.mg-tree-row.active'), 'old.ts')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Enter')
    await shows(page.locator('.mg-tree-row.active'), 'new.ts')
  })

  test('a file marked as viewed stays closed until it changes', async t => {
    const { file, write } = await review(t, { change: ({ write }) => write('b.ts', 'b\n') })
    const code = (path: string) => file(path).locator('.d2h-diff-tbody')
    await file('a.ts').getByRole('button', { name: 'Viewed' }).click()
    await code('a.ts').waitFor({ state: 'hidden' })
    await write('b.ts', 'b\nc\n')
    await file('b.ts').getByText('+2').waitFor()
    assert.equal(await code('a.ts').isVisible(), false)
    await write('a.ts', 'one\n2\n3\n')
    await code('a.ts').waitFor()
    assert.equal(await file('a.ts').getByRole('button', { name: 'Viewed' }).getAttribute('aria-pressed'), 'false')
    await file('a.ts').getByRole('button', { name: 'Collapse file' }).click()
    await code('a.ts').waitFor({ state: 'hidden' })
  })

  test('a comment goes to the agent, and the conversation stays beside its line', async t => {
    const { agent, page, line, startComment } = await review(t)
    const box = await startComment('a.ts', '2')
    await box.locator('textarea').fill('Why **two**?')
    await box.getByRole('button', { name: 'Preview' }).click()
    await shows(box.locator('.mg-preview strong'), 'two')
    await box.getByRole('button', { name: 'Write' }).click()
    await box.locator('textarea').press('Control+Enter')
    const asked = await agent.next(CHANNEL)
    assert.deepEqual([asked.content, asked.meta.file, asked.meta.line, asked.meta.side], ['Why **two**?', 'a.ts', '2', 'right'])
    await box.waitFor({ state: 'detached' })

    const thread = line('a.ts', '2').locator('+ .comment-thread-row')
    await shows(thread.locator('.mg-comment-body'), 'Why two?')
    await shows(page.locator('#comments-count'), '1')
    await shows(page.locator('.mg-tree-comments'), '1')
    await answer(agent, asked, 'Looking', true)
    await shows(thread.locator('.mg-comment-ephemeral .mg-comment-body'), 'Looking')
    await answer(agent, asked, 'It counts')
    await shows(thread.locator('.mg-comment-body'), 'Why two?', 'It counts')
    await shows(thread.locator('.mg-comment-header strong'), 'Ada', 'claude')

    await thread.getByRole('button', { name: 'Write a reply' }).click()
    const reply = await say(agent, thread, 'Fine')
    assert.equal(reply.meta.thread_id, asked.meta.thread_id)
    await shows(thread.locator('.mg-comment-body'), 'Why two?', 'It counts', 'Fine')
    await thread.getByRole('button', { name: 'Resolve conversation' }).click()
    await shows(thread.locator('.mg-label'), 'Resolved')
    await thread.locator('.mg-thread-body').waitFor({ state: 'hidden' })
    await shows(page.locator('#comments-count'))
  })

  test('dragging over line numbers comments on them all, deleted ones too', async t => {
    const { agent, page, line, startComment } = await review(t)
    const numbers = (text: string) => line('a.ts', text).locator('.d2h-code-linenumber')
    await numbers('two').hover()
    await page.mouse.down()
    await numbers('three').hover()
    await page.mouse.up()
    const box = page.locator('.comment-input-row')
    await shows(box.locator('.mg-thread-title'), 'Add a comment on lines L2 to R3')
    const { meta } = await say(agent, box, 'These?')
    assert.deepEqual([meta.start_line, meta.start_side, meta.line, meta.side], ['2', 'left', '3', 'right'])
    await shows(line('a.ts', 'three').locator('+ tr .mg-thread-title'), 'Comment on lines L2 to R3')

    await (await startComment('a.ts', 'one')).locator('textarea').press('Escape')
    await box.waitFor({ state: 'detached' })
  })

  test('a comment can be on a whole file, or on nothing in particular', async t => {
    const { agent, page, file } = await review(t)
    await file('a.ts').getByRole('button', { name: 'Comment on file' }).click()
    const { meta } = await say(agent, page.locator('.comment-input-row'), 'Rename this')
    assert.deepEqual([meta.file, meta.line], ['a.ts', undefined])
    await shows(file('a.ts').locator('.comment-thread-row .mg-thread-title'), 'Comment on file')

    await page.locator('#general-input').fill('Nice work')
    await page.locator('#general-input').press('Enter')
    assert.equal((await agent.next(CHANNEL)).content, 'Nice work')
    await eventually(() => page.locator('#general-input').inputValue(), '')
    // With no place in the diff, it opens the panel.
    await shows(page.locator('#comments-list .mg-comment-body'), 'Rename this', 'Nice work')
    await page.locator('#general-input').evaluate((el: HTMLInputElement) => { el.value = 'x'.repeat(65 * 1024) })
    await page.locator('#general-send').click()
    await shows(page.locator('#chat-toggle .mg-send-state'), 'Not sent: the comment is over 64 KB')
  })

  test('a file takes another comment below one that has a table', async t => {
    const { agent, page, file } = await review(t)
    const commentOnFile = file('a.ts').getByRole('button', { name: 'Comment on file' })
    await commentOnFile.click()
    const asked = await say(agent, page.locator('.comment-input-row'), 'What does it hold?')
    await answer(agent, asked, '| line | value |\n|---|---|\n| 2 | 2 |')
    await file('a.ts').locator('.comment-thread-row table').waitFor()
    await commentOnFile.click()
    await say(agent, file('a.ts').locator('.d2h-diff-tbody > .comment-thread-row + .comment-input-row'), 'And line 3?')
    await shows(file('a.ts').locator('.d2h-diff-tbody > .comment-thread-row .mg-thread-title'), 'Comment on file', 'Comment on file')
  })

  test('a box being written in keeps its text, caret and line while the file changes', async t => {
    const { agent, page, line, file, dir, write, startComment } = await review(t, { change: ({ write }) => write('b.ts', 'b\n') })
    const box = await startComment('a.ts', '2')
    await box.locator('textarea').pressSequentially('Why two?')
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft')
    await write('a.ts', 'zero\none\n2\nthree\n')
    await line('a.ts', 'zero').waitFor()
    await page.keyboard.type('only ')
    await eventually(() => box.locator('textarea').inputValue(), 'Why only two?')
    await shows(line('a.ts', '2').locator('+ tr .mg-thread-title'), 'Add a comment on line R3')

    await write('a.ts', 'zero\none\n22\nthree\n')
    await shows(box.locator('.mg-label'), 'Outdated')
    // It waits out of sight while its file has no changes, and while no file has.
    await write('a.ts', 'one\ntwo\nthree\n')
    await file('a.ts').waitFor({ state: 'detached' })
    assert.equal(await file('b.ts').count(), 1)
    await rm(join(dir, 'b.ts'))
    await page.getByText('No changes detected').waitFor()
    await write('a.ts', 'zero\none\n22\nthree\n')
    await eventually(() => box.locator('textarea').inputValue(), 'Why only two?')
    await send(box)
    const { content, meta } = await agent.next(CHANNEL)
    assert.deepEqual([content, meta.file, meta.line], ['On former line 3:\n\n```\n2\n```\n\nWhy only two?', 'a.ts', undefined])
  })

  test('hidden lines open in steps or all at once, and stay open for a comment', async t => {
    const { agent, page, line, lines, write, startComment } = await review(t, { change: addLongFile })
    const count = async () => (await lines('long.ts')).length
    // Three lines either side of the change, which is two.
    await eventually(count, 8)
    await page.getByRole('button', { name: 'Expand up from line 27' }).click()
    await eventually(count, 29)
    await shows(line('long.ts', 'line 6'), '6 6 line 6')
    await write('long.ts', ['line 0', ...LONG.with(29, 'LINE 30')].join('\n') + '\n')
    await line('long.ts', 'line 0').waitFor()
    assert.ok((await lines('long.ts')).includes(' line 6'))

    await page.getByRole('button', { name: 'Expand all lines' }).last().click()
    await eventually(count, 62)
    const box = await startComment('long.ts', 'line 50')
    assert.equal((await say(agent, box, 'And this?')).meta.line, '51')
    await line('long.ts', 'line 50').locator('+ .comment-thread-row').waitFor()
    await page.getByRole('button', { name: 'Collapse unchanged lines' }).click()
    await line('long.ts', 'line 20').waitFor({ state: 'detached' })
    await page.reload()
    await shows(line('long.ts', 'line 50').locator('+ tr .mg-comment-body'), 'And this?')
    await shows(line('long.ts', 'line 20'))
  })

  test('a conversation follows its line, and is outdated once that changes', async t => {
    const { agent, page, line, write, startComment } = await review(t, { change: ({ write }) => write('b.ts', 'b\n') })
    await say(agent, await startComment('a.ts', '2'), 'Why?')
    await write('a.ts', 'zero\none\n2\nthree\n')
    await shows(line('a.ts', '2').locator('+ tr .mg-thread-title'), 'Comment on line R3')
    await page.locator('#comments-toggle').click()
    const card = page.locator('#comments-list .mg-thread')
    await shows(card.locator('.mg-thread-title'), 'a.ts Line 3')
    await write('a.ts', 'zero\none\n22\nthree\n')
    await shows(card.locator('.mg-label'), 'Outdated')
    await shows(card.locator('.mg-thread-code'), '32')
    await shows(page.locator('.comment-thread-row'))
    await write('a.ts', 'one\ntwo\nthree\n')
    await shows(card.locator('.mg-label'), 'Not in diff')
    await write('a.ts', 'one\n2\nthree\n')
    await shows(line('a.ts', '2').locator('+ tr .mg-comment-body'), 'Why?')
  })

  test('the Comments panel lists conversations, goes to them, and shares their reply box', async t => {
    const { agent, page, file, line, startComment } = await review(t, { change: addLongFile })
    await say(agent, await startComment('a.ts', '2'), 'First')
    await say(agent, await startComment('long.ts', 'LINE 30'), 'Second')
    await page.locator('#comments-toggle').click()
    const panel = page.locator('#comments-panel')
    const said = panel.locator('.mg-comment-body')
    await shows(said, 'First', 'Second')
    await line('a.ts', '2').locator('+ tr').getByRole('button', { name: 'Resolve conversation' }).click()
    await shows(said, 'Second')
    await shows(panel.locator('.mg-panel-summary'), 'Showing 1 of 2 conversations')
    await panel.getByRole('button', { name: 'All' }).click()
    await shows(panel.locator('.mg-thread-title'), 'a.ts Line 2', 'long.ts Line 30')
    await file('a.ts').getByRole('button', { name: 'Viewed' }).click()
    await panel.getByRole('button', { name: 'a.ts' }).click()
    await shows(line('a.ts', '2').locator('+ tr .mg-comment-body'), 'First')

    const inDiff = line('long.ts', 'LINE 30').locator('+ tr')
    await panel.getByRole('button', { name: 'Write a reply' }).last().click()
    await panel.locator('textarea').fill('Half a thought')
    await inDiff.getByRole('button', { name: 'Replying in the Comments panel' }).click()
    assert.equal(await inDiff.locator('textarea').inputValue(), 'Half a thought')
    await panel.locator('textarea').waitFor({ state: 'detached' })
    await inDiff.getByRole('button', { name: 'Cancel' }).click()

    await page.reload()
    await shows(said, 'Second')
  })

  test('minimized, a conversation is a bubble that opens it', async t => {
    const { agent, page, line, startComment } = await review(t)
    await say(agent, await startComment('a.ts', '2'), 'Why?')
    await page.locator('.comment-thread-row').waitFor()
    await page.locator('#minimize-toggle').click()
    await page.locator('.comment-thread-row').waitFor({ state: 'detached' })
    const bubble = line('a.ts', '2').locator('.mg-bubble')
    await shows(bubble, 'A 1')
    await bubble.click()
    await shows(page.locator('.comment-thread-row .mg-comment-body'), 'Why?')
    await page.getByRole('button', { name: 'Minimize to a bubble' }).click()
    await page.locator('.comment-thread-row').waitFor({ state: 'detached' })
    await page.reload()
    await shows(bubble, 'A 1')
  })

  test('a commit puts a conversation away, and a reply brings it back', async t => {
    const session = await review(t)
    const { agent, page, git, startComment } = session
    const asked = await say(agent, await startComment('a.ts', '2'), 'Why?')
    await answer(agent, asked, 'It counts')
    await page.locator('#comments-toggle').click()
    // An answer that the reviewer may not have read keeps its conversation from being put away.
    await showNextDiff(session)
    git('commit', '-q', '-m', 'count', 'a.ts')
    await shows(page.locator('#comments-list .mg-comment-body'))
    await page.getByText('Earlier').click()
    await shows(page.locator('.mg-commit-subject'), 'count')
    const earlier = page.locator('#earlier-commits')
    await shows(earlier.locator('.mg-comment-body'), 'Why?', 'It counts')
    await earlier.getByRole('button', { name: 'Write a reply' }).click()
    const list = page.locator('#comments-list')
    assert.equal((await say(agent, list, 'One more thing')).meta.thread_id, asked.meta.thread_id)
    await shows(list.locator('.mg-comment-body'), 'Why?', 'It counts', 'One more thing')
    await page.locator('#earlier').waitFor({ state: 'hidden' })
  })

  test('earlier conversations stay on show when an older request for them fails', async t => {
    const session = await review(t)
    const { agent, page, git, startComment } = session
    await answer(agent, await say(agent, await startComment('a.ts', '2'), 'Why?'), 'It counts')
    await page.locator('#comments-toggle').click()
    await showNextDiff(session)
    git('commit', '-q', '-m', 'count', 'a.ts')

    const held = new Promise<Route>(hold => page.route('**/api/earlier/*', hold, { times: 1 }))
    await page.getByText('Earlier').click()
    const older = await held
    // Closed and opened again, it asks again.
    await page.locator('.mg-commit-subject').click()
    await page.locator('.mg-commit-subject').click()
    const shown = page.locator('#earlier-commits .mg-earlier-threads')
    await shows(shown.locator('.mg-comment-body'), 'Why?', 'It counts')
    await Promise.all([page.waitForEvent('requestfailed'), older.abort()])
    // The page hears of the failure before the answer to a later request.
    await page.evaluate(() => fetch('/api/access'))
    await shows(shown.locator('.mg-comment-body'), 'Why?', 'It counts')
  })

  test("the agent's answer brings an earlier conversation back", async t => {
    const session = await review(t)
    const { agent, page, git, startComment } = session
    const asked = await say(agent, await startComment('a.ts', '2'), 'Why?')
    await answer(agent, asked, 'It counts')
    await page.locator('#comments-toggle').click()
    await showNextDiff(session)
    git('commit', '-q', '-m', 'count', 'a.ts')
    await page.getByText('Earlier').waitFor()
    await answer(agent, asked, 'It did, anyway')
    await shows(page.locator('#comments-list .mg-comment-body'), 'Why?', 'It counts', 'It did, anyway')
    await shows(page.locator('#comments-list .mg-thread-footer'), 'Resolve conversation')
    await page.locator('#earlier').waitFor({ state: 'hidden' })
  })

  test('a comment whose connection is lost stays locked, and is taken once when it is back', async t => {
    const link = new Link()
    const { agent, page, startComment } = await review(t, { link })
    const box = await startComment('a.ts', '2')
    await box.locator('textarea').fill('Did you get this?')
    link.passes = ({ type }) => type !== 'ack' && type !== 'thread'
    await send(box)
    await shows(box.locator('.mg-send-state'), 'Sending...')
    assert.equal((await agent.next(CHANNEL)).content, 'Did you get this?')
    await link.cut()
    await shows(page.locator('#status'), 'disconnected, retrying')
    await shows(box.locator('.mg-send-state'), 'Not confirmed: disconnected')
    await shows(page.locator('#unsent'), 'Copy unsent (1)')
    assert.equal(await box.locator('textarea').evaluate((el: HTMLTextAreaElement) => el.readOnly), true)
    await page.locator('#unsent').click()
    await shows(page.locator('#unsent'), 'Copied')
    assert.equal(await copied(page), 'a.ts, line R2:\n\nDid you get this?')
    link.passes = () => true
    link.restore()
    await box.waitFor({ state: 'detached' })
    await shows(page.locator('.comment-thread-row .mg-comment-body'), 'Did you get this?')
    await shows(page.locator('#unsent'))
    assert.equal(agent.count(CHANNEL), 0)
  })

  test("a page that can't open the review says why, and opens it once it can", async t => {
    const link = new Link()
    const { page } = await review(t, { link })
    const note = page.locator('#loading-state')
    const status = page.locator('#status.mg-status-alert')
    await link.cut()
    await page.reload()
    await shows(note, "Can't reach marginalia. Trying again...")
    await page.route('**/api/access', route => route.fulfill({ status: 403 }))
    await eventually(async () => /^This link is out of date, .* Ask the agent for the URL/.test(await note.innerText()), true)
    await shows(status, 'not authorised: open the URL the agent gives you')

    // A server from before folders, and then one that the page is for.
    link.passes = message => {
      if (message.type === 'init') link.send({ ...message, folders: undefined })
      return message.type !== 'init'
    }
    link.restore()
    await eventually(async () => /^This page can't show the review\. .* restart the agent's session/.test(await note.innerText()), true)
    await eventually(async () => /^can't open the review: /.test(await status.innerText()), true)
    link.passes = () => true
    await link.cut()
    link.restore()
    await note.waitFor({ state: 'hidden' })
    await isWatching(page)
  })

  test('a comment taken after its file left the diff is not offered again', async t => {
    const link = new Link()
    const { agent, page, file, write, startComment } = await review(t, { link })
    const box = await startComment('a.ts', '2')
    const acks: Parameters<Link['send']>[0][] = []
    link.passes = message => message.type !== 'ack' || acks.push(message) === 0
    await say(agent, box, 'Why?')
    await write('a.ts', 'one\ntwo\nthree\n')
    await file('a.ts').waitFor({ state: 'detached' })
    for (const ack of acks) link.send(ack)
    await write('a.ts', 'one\n2\nthree\n')
    await shows(page.locator('.comment-thread-row .mg-comment-body'), 'Why?')
    await shows(box)
  })

  test('a conversation says when the agent shows no sign of having it', async t => {
    const link = new Link()
    const { agent, page, startComment } = await review(t, { link })
    const { meta } = await say(agent, await startComment('a.ts', '2'), 'Why?')
    const note = page.locator('.comment-thread-row .mg-thread-unseen')
    await page.locator('.comment-thread-row').waitFor()
    await shows(note)
    link.send({ type: 'pickup', ask: true, unseen: [meta.thread_id] })
    await note.waitFor()
    await page.locator('#ask-notice').waitFor()
    link.send({ type: 'pickup', ask: false, unseen: [] })
    await note.waitFor({ state: 'detached' })
    await page.locator('#ask-notice').waitFor({ state: 'hidden' })
  })

  test('when the review starts again, what was being written is kept and nothing is sent', async t => {
    const link = new Link()
    const { agent, page, url, tabs, startComment } = await reviewWithDrawing(t, link)
    await tabs.getByRole('button', { name: 'Diff' }).click()
    const asked = await say(agent, await startComment('a.ts', '2'), 'Why?')
    await page.locator('.comment-thread-row').getByRole('button', { name: 'Write a reply' }).click()
    await page.locator('.comment-thread-row textarea').fill('Half a reply')
    await tabs.getByRole('button', { name: 'Sketch', exact: true }).click()
    await page.locator('#tab-comment').click()
    await page.locator('#tab-comments textarea').fill('Half a thought')
    await page.locator('#general-input').fill('Never confirmed')
    link.passes = ({ type }) => type !== 'ack'
    await page.locator('#general-send').click()
    assert.equal((await agent.next(CHANNEL)).content, 'Never confirmed')
    await agent.call('stop')
    await agent.call('start', { port: Number(new URL(url()).port) })
    link.passes = () => true

    await shows(page.locator('#chat-toggle .mg-send-state'), 'Not sent: the review restarted')
    await shows(page.locator('#unsent'), 'Copy unsent (2)')
    await shows(page.locator('.comment-thread-row'))
    await tabs.waitFor({ state: 'hidden' })
    const box = page.locator('#comments-list .comment-input-row')
    await shows(box.locator('.mg-thread-title'), 'General comment')
    assert.equal(await box.locator('textarea').inputValue(), 'Half a thought')
    assert.equal(agent.count(CHANNEL), 0)
    const sent = await say(agent, box, 'A whole thought')
    assert.equal(sent.meta.drawing, undefined)
    assert.notEqual(sent.meta.thread_id, asked.meta.thread_id)
  })

  async function reviewWithDrawing(t: TestContext, link?: Link) {
    const session = await review(t, { change: addLongFile, link })
    const { agent, home, page } = session
    const file = join(home, 'sketch.html')
    await writeFile(file, '<h2>How it counts</h2><p data-file="long.ts:10">long</p><div data-code="a.ts:1-3"></div>')
    assert.match(await agent.call('draw', { file, title: 'Sketch' }), /drawn \d+px wide/)
    return { ...session, drawing: file, frame: page.frameLocator('#drawings iframe.mg-shown'), tabs: page.locator('#view-tabs') }
  }

  test('a drawing opens in a tab, which closes and opens again', async t => {
    const { agent, page, frame, tabs, line, drawing } = await reviewWithDrawing(t)
    await shows(frame.locator('h2'), 'How it counts')
    await shows(frame.locator('.d2h-code-line-ctn'), 'one', 'two', '2', 'three')
    await shows(tabs.locator('[aria-current=page]'), 'Sketch')
    await page.locator('#tab-comment').click()
    assert.equal((await say(agent, page.locator('#tab-comments'), 'Draw it bigger')).meta.drawing, drawing)
    await shows(page.locator('#tab-comments .mg-comment-body'), 'Draw it bigger')

    await page.locator('.mg-tree-file').getByText('a.ts').click()
    await shows(tabs.locator('[aria-current=page]'), 'Diff')
    await tabs.getByRole('button', { name: 'Sketch', exact: true }).click()
    await frame.getByText('long').click()
    await shows(tabs.locator('[aria-current=page]'), 'Diff')
    await shows(line('long.ts', 'line 10'), '10 10 line 10')
    await page.getByRole('button', { name: 'Close Sketch' }).click()
    await tabs.waitFor({ state: 'hidden' })
    await page.locator('#closed-drawings').click()
    await page.locator('#closed-list').getByRole('button', { name: 'Sketch' }).click()
    await shows(frame.locator('h2'), 'How it counts')
  })

  test('a drawing waits in its tab while the reviewer is writing', async t => {
    const { agent, page, home, startComment } = await review(t)
    await (await startComment('a.ts', '2')).locator('textarea').fill('Half a thought')
    const file = join(home, 'sketch.html')
    await writeFile(file, '<h2>How it counts</h2>')
    await agent.call('draw', { file, title: 'Sketch' })
    const tabs = page.locator('#view-tabs')
    await shows(tabs.locator('[aria-current=page]'), 'Diff')
    await shows(tabs.locator('.mg-unseen'), 'Sketch')
  })

  test("a comment on a drawing's code is the same conversation in the diff", async t => {
    const { agent, page, frame, tabs, line, write } = await reviewWithDrawing(t)
    await lineIn(frame, '2').locator('.d2h-code-linenumber').click()
    await frame.locator('textarea').fill('Why two?')
    await write('a.ts', 'zero\none\n2\nthree\n')
    await shows(frame.locator('.mg-comment-form .mg-thread-title'), 'Add a comment on line R3')
    assert.equal(await frame.locator('textarea').inputValue(), 'Why two?')
    await frame.getByRole('button', { name: 'Comment', exact: true }).click()
    const asked = await agent.next(CHANNEL)
    assert.deepEqual([asked.content, asked.meta.file, asked.meta.line], ['Why two?', 'a.ts', '3'])
    await answer(agent, asked, 'It counts')
    await shows(frame.locator('.mg-comment-body'), 'Why two?', 'It counts')
    await tabs.getByRole('button', { name: 'Diff' }).click()
    const thread = line('a.ts', '2').locator('+ tr')
    await shows(thread.locator('.mg-comment-body'), 'Why two?', 'It counts')
    await thread.getByRole('button', { name: 'Resolve conversation' }).click()
    await page.locator('#minimize-toggle').click()
    await tabs.getByRole('button', { name: 'Sketch', exact: true }).click()
    await frame.locator('.mg-thread').waitFor({ state: 'detached' })
    await frame.locator('.mg-bubble').click()
    await shows(frame.locator('.mg-thread .mg-label'), 'Resolved')
    await shows(page.locator('#comments-count'))
  })

  test('a box stays with its drawing when that shows other code', async t => {
    const { agent, page, frame, drawing } = await reviewWithDrawing(t)
    await lineIn(frame, '2').locator('.d2h-code-linenumber').click()
    await frame.locator('textarea').fill('Why two?')
    await writeFile(drawing, '<div data-code="long.ts:1-3"></div>')
    await agent.call('draw', { file: drawing, title: 'Sketch' })
    await shows(frame.locator('.d2h-code-line-ctn'), 'line 1', 'line 2', 'line 3')
    const box = page.locator('#tab-comments .comment-input-row')
    await shows(box.locator('.mg-thread-title'), 'a.ts Line 2')
    await shows(box.locator('.mg-thread-code'), '22')
    assert.equal(await box.locator('textarea').inputValue(), 'Why two?')
    const { meta } = await say(agent, box, 'Why two?')
    assert.deepEqual([meta.file, meta.line], ['a.ts', '2'])
  })

  test('code outside the diff has its conversations in its own tab', async t => {
    const { agent, page } = await review(t, {
      change: async ({ write, git }) => {
        await write('same.ts', 'un\ndeux\n')
        git('add', 'same.ts')
        git('commit', '-q', '-m', 'add same')
      }
    })
    await agent.call('show_context', { file: 'same.ts' })
    const frame = page.frameLocator('#drawings iframe.mg-shown')
    await lineIn(frame, 'deux').locator('.d2h-code-linenumber').click()
    await frame.locator('textarea').fill('French?')
    await frame.getByRole('button', { name: 'Comment', exact: true }).click()
    await agent.next(CHANNEL)
    const tabs = page.locator('#view-tabs')
    await tabs.getByRole('button', { name: 'Diff' }).click()
    await page.locator('#comments-toggle').click()
    const card = page.locator('#comments-list .mg-thread')
    await shows(card.locator('.mg-label'), 'Not in diff')
    await card.getByRole('button', { name: 'same.ts' }).click()
    await shows(tabs.locator('[aria-current=page]'), 'same.ts')
    await shows(frame.locator('.mg-comment-body'), 'French?')
  })

  test('a conversation the agent starts leaves the reviewer where they are', async t => {
    const { agent, page, line, tabs } = await reviewWithDrawing(t)
    await agent.call('comment', { file: 'long.ts', line: 50, text: 'This is the one' })
    await tabs.locator('.mg-unseen').getByText('Diff').waitFor()
    await shows(tabs.locator('[aria-current=page]'), 'Sketch')
    assert.equal(await page.locator('#comments-panel').isVisible(), false)
    await tabs.getByRole('button', { name: 'Diff' }).click()
    await shows(tabs.locator('.mg-unseen'))
    // Its line was hidden.
    await shows(line('long.ts', 'line 50').locator('+ tr .mg-comment-body'), 'This is the one')

    const scrolled = () => page.locator('.mg-diff').evaluate(el => el.scrollTop)
    await page.locator('.mg-diff').evaluate(el => { el.scrollTop = 0 })
    await page.getByRole('button', { name: 'Expand all lines' }).last().click()
    await line('long.ts', 'line 60').waitFor()
    await agent.call('comment', { file: 'long.ts', line: 60, text: 'And this is the last' })
    await line('long.ts', 'line 60').locator('+ .comment-thread-row').waitFor()
    assert.equal(await scrolled(), 0)
    assert.equal(await page.locator('#comments-panel').isVisible(), false)
  })

  /** A review with a worktree beside it, not yet open, where line 3 of a.ts is changed. */
  async function reviewBesideWorktree(t: TestContext, options?: Parameters<typeof review>[1]) {
    const session = await review(t, options)
    const { git, home, page } = session
    const tree = join(home, 'tree')
    git('worktree', 'add', '-q', '-b', 'other', tree)
    await writeFile(join(tree, 'a.ts'), 'one\ntwo\nIII\n')
    const tabs = page.locator('#view-tabs')
    return {
      ...session, tree, tabs,
      onShow: tabs.locator('[aria-current=page]'),
      unseen: tabs.locator('.mg-unseen'),
      switchTo: (name: string) => tabs.getByRole('button', { name, exact: true }).click()
    }
  }

  test('each folder has a tab, with its own files, comments and base', async t => {
    const { agent, git, page, start, tree, dir, tabs, onShow, switchTo, line, lines, startComment } = await reviewBesideWorktree(t)
    await writeFile(join(tree, 'b.ts'), 'b\n')
    await start({ dir: tree })
    await shows(tabs.locator('.mg-view'), 'project', 'tree')
    await switchTo('tree')
    const files = page.locator('.mg-tree-file')
    await shows(files, 'a.ts', 'b.ts')
    await eventually(() => whereIs(page), [tree, 'other vs HEAD ▾'])

    const inTree = await say(agent, await startComment('a.ts', 'III'), 'Roman?')
    await switchTo('project')
    await shows(files, 'a.ts')
    await eventually(() => whereIs(page), [dir, 'main vs HEAD ▾'])
    const inProject = await say(agent, await startComment('a.ts', '2'), 'Digits?')
    await page.locator('#general-input').fill('Both?')
    await page.locator('#general-send').click()
    const general = await agent.next(CHANNEL)
    assert.deepEqual(await Promise.all([inTree, inProject, general].map(({ meta }) => realpath(meta.dir))), [tree, dir, dir])
    await shows(line('a.ts', '2').locator('+ tr .mg-comment-body'), 'Digits?')
    await shows(files, 'a.ts 1')

    const cards = page.locator('#comments-list .mg-thread-header')
    await shows(cards, 'a.ts Line 3 tree', 'a.ts Line 2 project', 'General comment project')
    await cards.first().getByRole('button', { name: 'a.ts' }).click()
    await shows(onShow, 'tree')
    await shows(line('a.ts', 'III').locator('+ tr .mg-comment-body'), 'Roman?')

    await answer(agent, inTree, 'Yes')
    // An answer that the reviewer may not have read keeps its conversation from being put away.
    for (const text of ['c', 'd']) {
      await writeFile(join(tree, 'b.ts'), `${text}\n`)
      await line('b.ts', text).waitFor()
    }
    git('-C', tree, 'commit', '-q', '-a', '-m', 'change three')
    await shows(page.locator('#earlier > summary'), 'Earlier 1')
    await shows(cards, 'a.ts Line 2 project', 'General comment project')
    await page.locator('#base').click()
    await page.locator('#base-list').getByText('main').click()
    await eventually(() => lines('a.ts'), [' one', ' two', '-three', '+III'])
    await shows(page.locator('#base .mg-base-name'), 'main')
    await shows(cards.filter({ hasText: 'tree' }), 'a.ts Line 3 tree')
    await switchTo('project')
    await shows(page.locator('#base .mg-base-name'), 'HEAD')
  })

  test('the reviewer adds a worktree beside the tabs, and is shown it', async t => {
    const { git, home, page } = await review(t)
    const tabs = page.locator('#view-tabs')
    const adder = page.getByRole('button', { name: 'Add a worktree' })
    await isWatching(page)
    await tabs.waitFor({ state: 'hidden' })

    git('worktree', 'add', '-q', '-b', 'other', join(home, 'tree'))
    await writeFile(join(home, 'tree', 'a.ts'), 'one\ntwo\nIII\n')
    await adder.click()
    const rows = page.locator('.mg-worktrees button')
    await shows(rows, 'tree other 1 changed')
    git('worktree', 'add', '-q', '--detach', join(home, 'look'))
    await shows(rows, 'look no branch no changes', 'tree other 1 changed')
    await rows.filter({ hasText: 'tree' }).click()
    await shows(tabs.locator('.mg-view'), 'project', 'tree')
    await shows(tabs.locator('[aria-current=page]'), 'tree')
    await shows(lineIn(page.locator('.mg-current'), 'III'), '3 + III')
    await shows(rows)

    // Once there's none to add, only the tabs are left.
    await adder.click()
    await rows.click()
    await shows(tabs.locator('[aria-current=page]'), 'look')
    await adder.waitFor({ state: 'hidden' })
  })

  test('a worktree can be picked while the changes in each are being counted', async t => {
    const { page, tree, onShow } = await reviewBesideWorktree(t)
    const counts: Route[] = []
    await page.route('**/api/worktrees', route => { counts.push(route) })
    const asked = (times: number) => eventually(async () => counts.length, times)
    const adder = page.getByRole('button', { name: 'Add a worktree' })
    const row = page.locator('.mg-worktrees button')
    await adder.click()
    await asked(1)
    await page.keyboard.press('Escape')
    await adder.click()
    await asked(2)
    await shows(row, 'tree other')
    await counts[1]!.continue()
    await shows(row, 'tree other 1 changed')

    // The first answer comes last, and is out of date.
    const { changes } = await (await counts[0]!.fetch()).json()
    await counts[0]!.fulfill({ json: { changes: Object.fromEntries(Object.keys(changes).map(dir => [dir, 9])) } })
    await asked(3)
    await shows(row, 'tree other 1 changed')

    await writeFile(join(tree, 'b.ts'), 'b\n')
    await row.hover()
    await page.mouse.down()
    await counts[2]!.continue()
    await shows(row, 'tree other 2 changed')
    await page.mouse.up()
    await shows(onShow, 'tree')
  })

  test('a worktree that is slow to open waits in its tab once the reviewer has moved on', async t => {
    const link = new Link()
    const { page, onShow, unseen } = await reviewBesideWorktree(t, { link })
    const held: Message[] = []
    link.passes = message => {
      if (held.length === 0 && message.type !== 'folder') return true
      held.push(message)
      return false
    }
    const adder = page.getByRole('button', { name: 'Add a worktree' })
    const row = page.locator('.mg-worktrees button')
    const note = page.locator('#worktree-picker .mg-picker-note')
    await adder.click()
    await row.click()
    await shows(note, 'Adding tree...')
    await eventually(async () => held.length > 0, true)
    link.send({ type: 'folder_error', dir: held[0]!.dir, error: 'the disk is on fire' })
    await shows(note, 'the disk is on fire')

    await row.click()
    await shows(note, 'Adding tree...')
    await page.keyboard.press('Escape')
    await shows(note)
    await adder.click()
    await shows(note, 'Adding tree...')
    link.passes = () => true
    for (const message of held) link.send(message)
    await shows(unseen, 'tree')
    await shows(onShow, 'project')
  })

  test('another folder waits in its tab, and says when it changes', async t => {
    const { agent, page, start, tree, onShow, unseen, switchTo, line, startComment } = await reviewBesideWorktree(t, { change: addLongFile })
    // Too low for the box, so typing in it scrolls the diff.
    await page.setViewportSize({ width: 1400, height: 500 })
    const box = await startComment('long.ts', 'LINE 30')
    await box.locator('textarea').pressSequentially('Wait')
    const scrolled = () => page.locator('.mg-diff').first().evaluate(el => el.scrollTop)
    const before = await scrolled()
    await start({ dir: tree })
    await shows(onShow, 'project')
    await shows(unseen, 'tree')
    await page.keyboard.type(' for it')

    // The line over what's on show has an edge while that's scrolled.
    const edge = page.locator('#where.mg-scrolled')
    assert.ok(before > 0)
    await edge.waitFor()
    await switchTo('tree')
    await edge.waitFor({ state: 'detached' })
    await shows(unseen)
    await shows(line('a.ts', 'III'), '3 + III')
    await switchTo('project')
    await edge.waitFor()
    assert.equal(await box.locator('textarea').inputValue(), 'Wait for it')
    assert.equal(await scrolled(), before)
    await writeFile(join(tree, 'a.ts'), 'one\ntwo\nthird\n')
    await shows(unseen, 'tree')
    await switchTo('tree')
    await shows(line('a.ts', 'third'), '3 + third')
    await switchTo('project')
    await agent.call('comment', { dir: tree, file: 'a.ts', line: 1, text: 'Start here' })
    await shows(unseen, 'tree')
    await shows(onShow, 'project')
    assert.equal(await page.locator('#comments-panel').isVisible(), false)
  })

  test('a diff that a drawing covers says when it changes, in any folder and after a lost connection', async t => {
    const link = new Link()
    const { agent, home, write, start, tree, openPage, onShow, unseen, switchTo } = await reviewBesideWorktree(t, { link })
    const sketch = join(home, 'sketch.html')
    await writeFile(sketch, '<p>Shapes</p>')
    await agent.call('draw', { file: sketch, title: 'Ours' })
    await shows(onShow, 'Ours')
    await write('a.ts', 'one\nII\nthree\n')
    await shows(unseen, 'Diff')
    await switchTo('Diff')
    await shows(unseen)

    await start({ dir: tree })
    await switchTo('tree')
    await switchTo('project')
    await agent.call('draw', { file: sketch, title: 'Theirs', dir: tree })
    await shows(onShow, 'Theirs')
    await write('a.ts', 'one\n2\nthree\n')
    await shows(unseen, 'project')
    await writeFile(join(tree, 'a.ts'), 'one\ntwo\n3\n')
    await shows(unseen, 'project', 'tree')

    await switchTo('tree')
    await switchTo('project')
    await switchTo('Theirs')
    await shows(unseen)
    await link.cut()
    const other = await openPage()
    await write('a.ts', 'one\nII\nthree\n')
    await other.next('diff')
    link.restore()
    await shows(unseen, 'project')
  })

  test('a base is only picked for the folder it was picked in', async t => {
    const { page, start, tree, switchTo, line } = await reviewBesideWorktree(t)
    await start({ dir: tree })
    let held: Route[] | null = []
    await page.route(/\/api\/bases/, route => { if (held) held.push(route); else void route.continue() })
    await page.locator('#base').click()
    await page.keyboard.type('main')
    await page.keyboard.press('Enter')
    await eventually(async () => held!.length, 1)
    await switchTo('tree')
    const searched = page.waitForResponse(response => /tree&q=/.test(response.url()))
    const [first] = held
    held = null
    await first!.continue()
    await searched
    await writeFile(join(tree, 'a.ts'), 'one\ntwo\nthird\n')
    await line('a.ts', 'third').waitFor()
    for (const name of ['tree', 'project']) {
      await switchTo(name)
      await shows(page.locator('#base .mg-base-name'), 'HEAD')
    }
  })

  test('tabs switched while the connection is lost still say so, and show what changed once it is back', async t => {
    const link = new Link()
    const { agent, git, home, page, start, write, openPage, unseen, tree, switchTo } = await reviewBesideWorktree(t, { link })
    await start({ dir: tree })
    await shows(unseen, 'tree')
    await link.cut()
    const status = page.locator('#status')
    await shows(status, 'disconnected, retrying')
    await switchTo('tree')
    // At once, as the next try to connect says it again.
    assert.equal(await status.innerText(), 'disconnected, retrying')
    await shows(unseen)

    const other = await openPage()
    await write('a.ts', 'one\n2\n3\n')
    await other.next('diff')
    git('worktree', 'add', '-q', '-b', 'third', join(home, 'third'))
    await start({ dir: '../third' })
    link.restore()
    await shows(unseen, 'project', 'third')
    await eventually(async () => /^watching/.test(await status.innerText()), true)

    // A conversation the agent began meanwhile, on a diff that is as it was.
    await switchTo('project')
    await switchTo('third')
    await shows(unseen)
    await link.cut()
    await shows(status, 'disconnected, retrying')
    await agent.call('comment', { dir: tree, file: 'a.ts', line: 3, text: 'Start here' })
    link.restore()
    await shows(unseen, 'tree')
    await switchTo('tree')
    await link.cut()
    await shows(status, 'disconnected, retrying')
    await switchTo('project')
    link.restore()
    await eventually(async () => /^watching/.test(await status.innerText()), true)
    await shows(unseen)
  })

  test('a drawing has the code of its own folder, and comments on it go there', async t => {
    const { agent, home, page, start, tree, onShow, switchTo, line } = await reviewBesideWorktree(t)
    await start({ dir: tree })
    const sketch = join(home, 'sketch.html')
    await writeFile(sketch, '<p data-file="a.ts:3">the third</p><div data-code="a.ts"></div>')
    await agent.call('draw', { file: sketch, title: 'Sketch', dir: tree })
    const frame = page.frameLocator('#drawings iframe.mg-shown')
    await shows(frame.locator('.d2h-code-line-ctn'), 'one', 'two', 'three', 'III')
    await lineIn(frame, 'III').locator('.d2h-code-linenumber').click()
    await frame.locator('textarea').fill('Roman?')
    await frame.getByRole('button', { name: 'Comment', exact: true }).click()
    const { meta } = await agent.next(CHANNEL)
    assert.deepEqual([await realpath(meta.dir), meta.line], [tree, '3'])
    await shows(frame.locator('.mg-comment-body'), 'Roman?')
    await frame.getByText('the third').click()
    await shows(onShow, 'tree')
    await shows(line('a.ts', 'III').locator('+ tr .mg-comment-body'), 'Roman?')
    await switchTo('project')
    await shows(page.locator('.mg-current .mg-comment-body'))

    // What's around the drawing is about its folder too.
    await writeFile(join(tree, 'b.ts'), 'b\n')
    await switchTo('Sketch')
    await eventually(() => whereIs(page), [tree, 'other sketch.html'])
    await shows(page.locator('.mg-tree-file'), 'a.ts 1', 'b.ts')
    await page.locator('#general-input').fill('And overall?')
    await page.locator('#general-send').click()
    assert.equal(await realpath((await agent.next(CHANNEL)).meta.dir), tree)
    await switchTo('project')
    await shows(page.locator('.mg-tree-file'), 'a.ts')
  })

  test('a drawing from another folder waits while a general comment is being written', async t => {
    const { agent, home, page, start, tree, dir, onShow, unseen, switchTo } = await reviewBesideWorktree(t)
    await start({ dir: tree })
    await switchTo('tree')
    await switchTo('project')
    const sketch = join(home, 'sketch.html')
    await writeFile(sketch, '<p>Shapes</p>')
    const input = page.locator('#general-input')
    await input.fill('Rename it')
    await page.locator('.mg-current .d2h-file-name').first().click()
    await agent.call('draw', { file: sketch, title: 'Theirs', dir: tree })
    await shows(unseen, 'Theirs')
    await shows(onShow, 'project')
    await input.press('Enter')
    const { content, meta } = await agent.next(CHANNEL)
    assert.deepEqual([content, await realpath(meta.dir)], ['Rename it', dir])

    // One from the same folder changes nothing about the comment.
    await shows(page.locator('#comments-list .mg-comment-body'), 'Rename it')
    await input.fill('And this')
    await agent.call('draw', { file: sketch, title: 'Ours', dir })
    await shows(onShow, 'Ours')
  })

  test('a drawing that goes by itself leaves the reviewer in its folder, where a general comment then goes', async t => {
    const link = new Link()
    const { agent, home, page, start, url, dir, tree, openPage, onShow, switchTo } = await reviewBesideWorktree(t, { link })
    await start({ dir: tree })
    const sketch = join(home, 'sketch.html')
    await writeFile(sketch, '<p>Shapes</p>')
    await agent.call('draw', { file: sketch, title: 'Sketch', dir: tree })
    await shows(onShow, 'Sketch')
    const input = page.locator('#general-input')
    const sendIt = async () => {
      await input.press('Enter')
      const { content, meta } = await agent.next(CHANNEL)
      return [content, await realpath(meta.dir)]
    }

    const other = await openPage()
    const [{ id }] = other.init.drawings
    await input.fill('Rename it')
    other.send({ type: 'close_drawing', id, closed: true })
    await shows(onShow, 'tree')
    assert.deepEqual(await sendIt(), ['Rename it', tree])

    const reopen = async () => {
      await page.locator('#closed-drawings').click()
      await page.locator('#closed-list').getByRole('button', { name: 'Sketch' }).click()
      await shows(onShow, 'Sketch')
    }
    // The reviewer's own closing goes back to the diff they came from.
    await switchTo('project')
    await reopen()
    await page.getByRole('button', { name: 'Close Sketch' }).click()
    await shows(onShow, 'project')

    await reopen()
    await input.fill('And this')
    await link.cut()
    await agent.call('stop')
    await start({ dir, port: Number(new URL(url()).port) })
    await start({ dir: tree })
    link.restore()
    await shows(onShow, 'tree')
    assert.deepEqual(await sendIt(), ['And this', tree])
  })

  test('each folder keeps its own filter and closed directories in the file tree', async t => {
    const { page, start, dir, tree, switchTo } = await reviewBesideWorktree(t)
    for (const root of [dir, tree]) {
      await mkdir(join(root, 'src'))
      await writeFile(join(root, 'src/b.ts'), 'b\n')
    }
    await start({ dir: tree })
    const files = page.locator('.mg-tree-file .mg-tree-name')
    const filter = page.locator('#file-tree input')
    await shows(files, 'b.ts', 'a.ts')
    await page.locator('.mg-tree-dir').click()
    await shows(files, 'a.ts')
    await filter.fill('b.')
    await shows(files, 'b.ts')
    await switchTo('tree')
    assert.equal(await filter.inputValue(), '')
    await shows(files, 'b.ts', 'a.ts')
    await switchTo('project')
    assert.equal(await filter.inputValue(), 'b.')
    await shows(files, 'b.ts')
    await filter.press('Escape')
    await shows(files, 'a.ts')
  })

  test('the line over the diff says which branch is checked out, as it changes', async t => {
    const { git, page, dir } = await review(t)
    await eventually(() => whereIs(page), [dir, 'main vs HEAD ▾'])
    git('switch', '-q', '-c', 'counting')
    await eventually(() => whereIs(page), [dir, 'counting vs HEAD ▾'])
    git('switch', '-q', '--detach')
    await eventually(() => whereIs(page), [dir, 'no branch vs HEAD ▾'])
  })

  test('a file drawn for two folders has a tab for each, and keeps what is being written', async t => {
    const { agent, home, page, start, tree, dir, switchTo } = await reviewBesideWorktree(t)
    await start({ dir: tree })
    const sketch = join(home, 'sketch.html')
    await writeFile(sketch, '<div data-code="a.ts"></div>')
    await agent.call('draw', { file: sketch, title: 'Ours', dir })
    const frame = page.frameLocator('#drawings iframe.mg-shown')
    await lineIn(frame, 'one').locator('.d2h-code-linenumber').click()
    await frame.locator('textarea').fill('Half a thought')
    await agent.call('draw', { file: sketch, title: 'Theirs', dir: tree })
    await switchTo('Theirs')
    await shows(frame.locator('.d2h-code-line-ctn'), 'one', 'two', 'three', 'III')
    await switchTo('Ours')
    assert.equal(await frame.locator('textarea').inputValue(), 'Half a thought')
    await frame.getByRole('button', { name: 'Comment', exact: true }).click()
    assert.equal(await realpath((await agent.next(CHANNEL)).meta.dir), dir)
  })

  test('what was being written is kept when the review starts again on another folder, even if the first is added again', async t => {
    const { agent, page, url, tree, dir, write, start, switchTo, line, tabs, startComment, lines } = await reviewBesideWorktree(t)
    const box = await startComment('a.ts', '2')
    await box.locator('textarea').fill('Why digits?')
    await agent.call('stop')
    await agent.call('start', { dir: tree, port: Number(new URL(url()).port) })
    await eventually(() => lines('a.ts'), [' one', ' two', '-three', '+III'])
    await shows(tabs.locator('.mg-view'), 'Diff')
    const kept = page.locator('#comments-list .comment-input-row')
    await shows(kept.locator('.mg-thread-title'), 'a.ts Line 2')
    await write('a.ts', 'zero\none\n2\nthree\n')
    await start({ dir })
    await switchTo('project')
    await line('a.ts', 'zero').waitFor()
    await send(kept)
    const { content, meta } = await agent.next(CHANNEL)
    assert.equal(meta.type, 'general')
    assert.match(content, /^On a\.ts in .+project, line R2 when this was written:\n\n```\n2\n```\n\nWhy digits\?$/)
  })

  test('a comment on an old line of a renamed file names the file it was in', async t => {
    const { agent, page, file, line, startComment } = await review(t, {
      change: async session => {
        await addLongFile(session)
        await rename(join(session.dir, 'long.ts'), join(session.dir, 'longer.ts'))
      }
    })
    const { meta } = await say(agent, await startComment('longer.ts', 'line 30'), 'Was this right?')
    assert.deepEqual([meta.file, meta.line, meta.side], ['long.ts', '30', 'left'])
    await shows(line('longer.ts', 'line 30').locator('+ tr .mg-comment-body'), 'Was this right?')
    await shows(page.locator('.mg-tree-file').filter({ hasText: 'longer.ts' }).locator('.mg-tree-comments'), '1')
    await file('longer.ts').getByRole('button', { name: 'Copy file path' }).click()
    await file('longer.ts').locator('.mg-copied').waitFor()
    assert.equal(await copied(page), 'longer.ts')
  })

  test('leaving asks first while there is something unsent', async t => {
    const { page, startComment } = await review(t)
    const box = await startComment('a.ts', '2')
    await box.locator('textarea').pressSequentially('Wait')
    const asked: string[] = []
    page.on('dialog', async dialog => {
      asked.push(dialog.type())
      await dialog.dismiss()
    })
    await page.close({ runBeforeUnload: true })
    await eventually(async () => asked, ['beforeunload'])
    assert.equal(page.isClosed(), false)
    await box.getByRole('button', { name: 'Cancel' }).click()
    await page.close({ runBeforeUnload: true })
    await eventually(async () => page.isClosed(), true)
    assert.deepEqual(asked, ['beforeunload'])
  })

  test('the reviewer picks what to compare with', async t => {
    const { page, lines } = await review(t, {
      change: async ({ git, write }) => {
        git('tag', 'v1')
        await write('b.ts', 'b\n')
        git('add', 'b.ts')
        git('commit', '-q', '-m', 'add b')
      }
    })
    await shows(page.locator('.mg-tree-row'), 'a.ts')
    await page.locator('#base').click()
    await page.locator('#base-picker input').fill('v1')
    await page.locator('#base-list [role=option]').getByText('v1').waitFor()
    await page.keyboard.press('Enter')
    await shows(page.locator('.mg-base-name'), 'v1')
    await page.locator('#base-picker').waitFor({ state: 'hidden' })
    await eventually(() => lines('b.ts'), ['+b'])
  })

  test('the reviewer allows or refuses what the agent asks to run', async t => {
    const { agent, page } = await review(t)
    const bar = page.locator('#permission-bar')
    for (const [button, behavior] of [['Approve', 'allow'], ['Deny', 'deny']] as const) {
      await agent.client.notification({ method: `${CHANNEL}/permission_request`, params: { request_id: `r_${behavior}`, tool_name: 'Bash', description: 'List files', input_preview: 'ls' } })
      await shows(page.locator('#permission-text'), 'Claude wants to run Bash: List files')
      await bar.getByRole('button', { name: button }).click()
      const { request_id, behavior: verdict } = await agent.next(`${CHANNEL}/permission`)
      assert.deepEqual([request_id, verdict], [`r_${behavior}`, behavior])
      await bar.waitFor({ state: 'hidden' })
    }
    // Once the agent is at work again, its question was answered in the terminal.
    await agent.client.notification({ method: `${CHANNEL}/permission_request`, params: { request_id: 'r', tool_name: 'Bash', description: 'List files', input_preview: 'ls' } })
    await bar.waitFor()
    await agent.call('comment', { file: 'a.ts', line: 2, text: 'Done' })
    await bar.waitFor({ state: 'hidden' })
  })

  test('a comment is Markdown that can neither run nor load anything', async t => {
    const { agent, page } = await review(t)
    await page.locator('#general-input').fill('Show me')
    await page.locator('#general-send').click()
    await answer(agent, await agent.next(CHANNEL), '<b onclick="x">raw</b> [bad](javascript:alert(1)) [good](https://example.com/) ![cat](https://example.com/cat.png)\n\n```js\nconst two = 2\n```\n')
    const body = page.locator('#comments-list .mg-comment-body').last()
    await shows(body.locator('p'), '<b onclick="x">raw</b> bad good Image: cat')
    assert.deepEqual(await body.locator('a').evaluateAll(links => links.map(a => [(a as HTMLAnchorElement).href, (a as HTMLAnchorElement).rel])),
      [['https://example.com/', 'noopener noreferrer'], ['https://example.com/cat.png', 'noopener noreferrer']])
    await shows(body.locator('.hljs-keyword'), 'const')
    assert.equal(await body.locator('b, img').count(), 0)
  })

  test('the page comes back as the reviewer left it', async t => {
    const { page } = await review(t)
    const theme = () => page.evaluate(() => document.documentElement.dataset.theme)
    const before = await theme()
    await page.locator('#theme-toggle').click()
    await page.locator('#tree-toggle').click()
    await page.locator('#file-tree').waitFor({ state: 'hidden' })
    await page.reload()
    await page.locator('.d2h-file-wrapper').waitFor()
    assert.notEqual(await theme(), before)
    assert.equal(await page.locator('#file-tree').isVisible(), false)
    await page.locator('#tree-toggle').click()
    await page.locator('#file-tree').waitFor()
  })

  test('what the reviewer is reading stays where it is when the diff changes above it', async t => {
    const { page, file, line, write } = await review(t, { change: ({ write }) => write('z.ts', LONG.join('\n') + '\n') })
    await line('z.ts', 'line 30').evaluate(row => { row.scrollIntoView({ block: 'start' }) })
    const top = () => line('z.ts', 'line 35').evaluate(row => Math.round(row.getBoundingClientRect().top))
    const before = await top()
    await write('a.ts', ['one', ...LONG, 'three'].join('\n') + '\n')
    await file('a.ts').getByText('+60').waitFor({ state: 'attached' })
    await eventually(top, before)
    await shows(page.locator('.mg-tree-row.active'), 'z.ts')
  })

  test('the page says when the agent has to be asked, and when the diff fails', async t => {
    const { page, git, dir } = await review(t, { client: 'some-agent' })
    await page.locator('#ask-notice').waitFor()
    await writeFile(join(dir, '.git', 'HEAD'), 'nonsense\n')
    await page.locator('#status.mg-status-alert').getByText('diff failed').waitFor()
    await writeFile(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    await isWatching(page)
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'main')
  })

  test('a token in the address is kept for the browser and taken out of sight', async t => {
    const { page, url } = await review(t)
    await page.goto(`${url()}/?t=a-token-of-sixteen`)
    await page.locator('.d2h-file-wrapper').waitFor()
    assert.equal(page.url(), `${url()}/`)
    assert.equal(await page.evaluate(() => localStorage.getItem('marginalia-token')), 'a-token-of-sixteen')
  })

  test('a mangled token is left out, even one kept from before', async t => {
    const { page, url } = await review(t)
    const token = () => page.evaluate(() => localStorage.getItem('marginalia-token'))
    await page.goto(`${url()}/?t=bad%20token`)
    await page.locator('.d2h-file-wrapper').waitFor()
    assert.equal(await token(), null)
    await page.evaluate(() => { localStorage.setItem('marginalia-token', 'bad token') })
    await page.reload()
    await page.locator('.d2h-file-wrapper').waitFor()
    assert.equal(await token(), null)
  })
})
