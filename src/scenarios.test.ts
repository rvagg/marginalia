import assert from 'node:assert/strict'
import { mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { fakeCodex } from './test-util/fake-codex.js'
import { openSession, until, type Message, type Session } from './test-util/session.js'

// What an agent and a page can count on, from a real marginalia process. Only
// openSession knows how that process is reached.

const CHANNEL = 'notifications/claude/channel'
const UPDATED = 'notifications/resources/updated'
const PENDING = { uri: 'marginalia://comments/pending' }

/** A comment on line 2 of a.ts, as the page sends it. */
const onLine2 = (text: string): Message =>
  ({ type: 'comment', file: 'a.ts', line: 2, side: 'right', text, anchor: { line: 2, text: '2', before: ['one'], after: ['three'] } })

/** A session with a change to line 2 of a.ts, its review open in a page. */
async function reviewing(session: Session) {
  await session.write('a.ts', 'one\n2\nthree\n')
  const report = await session.start()
  return { report, page: await session.openPage() }
}

/** Have a.ts edited and put back, so that the page has a diff taken since the answers so far. */
async function editAndUndo({ write }: Session, page: Awaited<ReturnType<Session['openPage']>>): Promise<void> {
  for (const text of ['one\n2\nthree\nfour\n', 'one\n2\nthree\n']) {
    await write('a.ts', text)
    await page.next('diff')
  }
}

async function pending({ client }: Session['agent']): Promise<string> {
  const { contents: [first] } = await client.readResource(PENDING)
  return first && 'text' in first ? first.text : ''
}

describe('a session with its own marginalia', { concurrency: 4 }, () => {
  test('the page opens on the changes in the project, and follows edits and the title', async t => {
    const { agent, dir, start, write, openPage } = await openSession(t)
    await write('a.ts', 'one\n2\nthree\n')
    await start({ title: 'Count' })
    const page = await openPage()
    const { diff, dir: projectDir, title, reviewer, agentName, base, threads, drawings } = page.init
    assert.match(diff, /^-two\n\+2$/m)
    assert.equal(await realpath(projectDir), dir)
    assert.deepEqual({ title, reviewer, agentName, base, threads, drawings },
      { title: 'Count', reviewer: 'Ada', agentName: 'claude', base: null, threads: [], drawings: [] })

    await write('new.ts', 'hello\n')
    assert.match((await page.next('diff')).diff, /^\+\+\+ b\/new\.ts$/m)
    await agent.call('set_title', { title: 'Count and greet' })
    assert.equal((await page.next('title')).title, 'Count and greet')
    assert.equal((await openPage()).init.title, 'Count and greet')
  })

  test('a review started in a subfolder takes paths from the root of the repository, as its diff does', async t => {
    const { agent, dir, start, write, openPage } = await openSession(t)
    await mkdir(join(dir, 'packages/b'), { recursive: true })
    await write('packages/b/file.ts', 'one\n')
    await start({ dir: join(dir, 'packages/b') })
    const { init: { dir: projectDir, diff } } = await openPage()
    assert.equal(await realpath(projectDir), dir)
    assert.match(diff, /^\+\+\+ b\/packages\/b\/file\.ts$/m)
    assert.match(await agent.call('comment', { file: 'packages/b/file.ts', line: 1, text: 'Why?' }), /^Started thread t_1 on packages\/b\/file\.ts:\nright 1: one$/)
    assert.match(await agent.call('comment', { file: 'file.ts', line: 1, text: 'Why?' }), /^error: .*can't read it \(ENOENT\)/)
  })

  test("a review is of the session's folder and base unless start names others", async t => {
    const { agent, git, home, start, openPage, dir } = await openSession(t, { env: { MARGINALIA_BASE: 'v1', CLAUDE_CODE_SESSION_ID: 'abc-123' } })
    git('tag', 'v1')
    git('init', '-q', join(home, 'other'))
    const opened = async () => {
      const { dir: projectDir, base, session } = (await openPage()).init
      return [await realpath(projectDir), base, session]
    }
    await start()
    assert.deepEqual(await opened(), [dir, 'v1', 'abc-123'])
    await writeFile(join(home, 'other/b.ts'), 'b\n')
    git('-C', '../other', 'add', '.')
    git('-C', '../other', 'commit', '-q', '-m', 'add b')
    await agent.call('stop')
    await start({ dir: '../other', base: 'HEAD' })
    assert.deepEqual(await opened(), [join(home, 'other'), 'HEAD', 'abc-123'])
  })

  // Windows takes `link/..` for the folder the link is in.
  test('a folder the agent names is found by following its links', { skip: process.platform === 'win32' }, async t => {
    const { agent, git, home, dir, start, openPage } = await openSession(t)
    const other = join(home, 'other')
    git('init', '-q', other)
    await mkdir(join(other, 'sub'))
    await writeFile(join(other, 'a.ts'), 'theirs\n')
    await symlink(join(other, 'sub'), join(dir, 'link'))
    for (const path of ['link/..', join(dir, 'link') + '/..']) {
      await start()
      await start({ dir: path })
      assert.equal((await openPage()).init.folders[1].dir, other, path)
      assert.match(await agent.call('comment', { dir: path, file: 'a.ts', line: 1, text: 'Why?' }), /\nright 1: theirs$/, path)
      await agent.call('stop')
    }
  })

  test('the reviewer picks another base from those the project has', async t => {
    const session = await openSession(t)
    session.git('tag', 'v1')
    await session.write('b.ts', 'b\n')
    session.git('add', '.')
    session.git('commit', '-q', '-m', 'add b')
    const { page } = await reviewing(session)
    assert.doesNotMatch(page.init.diff, /b\.ts/)

    const { exact, tags } = await (await session.get('/api/bases?q=v1')).json() as { exact: { ref: string }, tags: { matches: unknown[] } }
    assert.deepEqual([exact.ref, tags.matches], ['v1', [{ ref: 'v1' }]])
    page.send({ type: 'set_base', base: 'v1' })
    const { diff, base, from } = await page.next('diff')
    assert.match(diff, /^\+\+\+ b\/b\.ts$/m)
    assert.deepEqual([base, from], ['v1', session.git('rev-parse', 'v1')])
    assert.match(await session.agent.call('get_url'), /the merge-base of HEAD and v1\./)

    page.send({ type: 'set_base', base: 'v2' })
    assert.match((await page.next('base_error')).error, /base "v2" is not a commit/)
    assert.equal((await session.openPage()).init.base, 'v1')
  })

  test('a review started against a commit message search keeps the commit it finds', async t => {
    const { git, home, start, openPage } = await openSession(t)
    await start({ base: ':/add' })
    const { instance, base } = (await openPage()).init
    assert.equal(base, git('rev-parse', '--short', 'HEAD'))

    // A folder that can't be added leaves the review as it was.
    git('init', '-q', join(home, 'other'))
    assert.match(await start({ dir: '../other', base: ':/nothing' }), /^failed to start: .*base ":\/nothing" is not a commit/)
    const { init } = await openPage()
    assert.deepEqual([init.instance, init.folders.length], [instance, 1])
  })

  test('starting after a stop opens a fresh review, which keeps only the title', async t => {
    const session = await openSession(t)
    const { agent, home, start, openPage } = session
    await start({ title: 'Count', base: 'HEAD' })
    await agent.call('show_context', { file: 'a.ts' })
    const first = await openPage()
    await first.submit({ type: 'general', text: 'Nice.' }, 'c1')
    assert.deepEqual([first.init.drawings.length, (await first.next('thread')).thread.id], [1, 't_1'])

    const other = join(home, 'other')
    session.git('init', '-q', other)
    await writeFile(join(other, 'b.ts'), 'b\n')
    await agent.call('stop')
    await first.closed
    await start({ dir: other })
    const second = await openPage()
    const { dir: projectDir, diff, title, base, threads, drawings, instance } = second.init
    assert.equal(await realpath(projectDir), other)
    assert.match(diff, /^\+\+\+ b\/b\.ts$/m)
    assert.deepEqual({ title, base, threads, drawings }, { title: 'Count', base: null, threads: [], drawings: [] })
    assert.notEqual(instance, first.init.instance)
    assert.equal(await pending(agent), '(no pending comments)')

    // The page may send its text again, and an id from before names nothing.
    await second.submit({ type: 'general', text: 'Nice.' }, 'c1')
    assert.equal((await second.next('thread')).thread.id, 't_2')
  })

  test('a folder that is already open is left as it is, and the agent is told how to begin afresh', async t => {
    const session = await openSession(t)
    const { dir, start } = session
    const { page } = await reviewing(session)
    await page.submit({ type: 'general', text: 'Nice.' })
    await mkdir(join(dir, 'sub'))
    for (const args of [{}, { dir: 'sub', base: 'HEAD', title: 'Again', port: 1 }]) {
      const report = await start(args)
      assert.ok(report.includes(`is already open, at ${session.url()}\n`), report)
      assert.match(report, /The diff compares the files in .+project.*call stop and then start/s)
      assert.equal(report.includes('call set_title'), 'title' in args)
    }
    const { init } = await session.openPage()
    assert.deepEqual([init.instance, init.threads.length, init.title, init.base], [page.init.instance, 1, '', null])
  })

  test('another worktree joins the review, with its own diff, base, threads and code', async t => {
    const session = await openSession(t)
    const { agent, git, home, start, write, get } = session
    const { page } = await reviewing(session)
    await page.submit(onLine2('Here?'))
    assert.equal((await agent.next(CHANNEL)).meta.dir, undefined)

    const tree = join(home, 'tree')
    git('worktree', 'add', '-q', '-b', 'other', tree)
    await writeFile(join(tree, 'a.ts'), 'one\ntwo\n3\n')
    assert.match(await start({ dir: tree, port: 1 }), /^failed to start: .*leave out port and host/)
    const report = await start({ dir: '../tree' })
    assert.ok(report.startsWith('added ') && report.includes(`in a tab of its own, at ${session.url()}\n`), report)
    const added = await page.next('folder')
    assert.equal(await realpath(added.dir), tree)
    assert.match(await pending(agent), / dir="[^"]*project" .*>\nHere\?/)
    assert.match(added.diff, /^-three\n\+3$/m)
    const { init } = await session.openPage()
    assert.deepEqual(init.folders.map(({ dir }: Message) => dir), [page.init.dir, added.dir])
    assert.equal(init.threads.length, 1)
    assert.match(await agent.call('get_url'), /in .*project, .*\n.*in .*tree, /)

    // Each message says which folder it's about.
    const diffWith = async (text: string) => {
      for (;;) {
        const message = await page.next('diff')
        if (message.diff.includes(text)) return message
      }
    }
    await writeFile(join(tree, 'b.ts'), 'b\n')
    const edited = await diffWith('b.ts')
    assert.equal(edited.dir, added.dir)
    page.send({ type: 'set_base', dir: added.dir, base: 'nowhere' })
    assert.equal((await page.next('base_error')).dir, added.dir)
    page.send({ type: 'set_base', dir: added.dir, base: 'main' })
    assert.deepEqual(await page.next('diff').then(({ dir, base }) => [dir, base]), [added.dir, 'main'])
    page.send({ type: 'set_base', dir: added.dir, base: '' })
    assert.deepEqual(await page.next('diff').then(({ dir, base }) => [dir, base]), [added.dir, null])
    const [, blob] = /^index \w+\.\.(\w+).*\n.*a\.ts$/m.exec(edited.diff)!
    const at = `?dir=${encodeURIComponent(added.dir)}`
    assert.deepEqual([(await get(`/api/blob/${blob}`)).status, (await get(`/api/blob/${blob}${at}`)).status], [404, 200])

    await page.submit({ ...onLine2('And there?'), dir: added.dir })
    assert.equal((await agent.next(CHANNEL)).meta.dir, added.dir)
    await page.submit({ type: 'general', text: 'Overall?' })
    assert.equal((await agent.next(CHANNEL)).meta.dir, page.init.dir)
    assert.equal((await page.submit({ type: 'general', dir: home, text: 'Lost?' })).error, "this folder isn't in the current review")

    // A commit takes only the threads of its own folder.
    for (const thread_id of ['t_1', 't_2', 't_3']) await agent.call('reply', { thread_id, message_id: thread_id.slice(2), text: 'Yes' })
    // An answer that the reviewer may not have read keeps its thread, and the first edit may be in a diff already begun.
    for (const text of ['c', 'd']) {
      await writeFile(join(tree, 'b.ts'), `${text}\n`)
      await diffWith(`+${text}\n`)
    }
    git('-C', tree, 'commit', '-q', '-a', '-m', 'change three')
    const { threads, earlier } = await page.next('threads')
    assert.deepEqual([threads.map(({ id }: Message) => id), earlier[0].threads], [['t_1', 't_3'], ['t_2']])
    await write('a.ts', 'one\n2\n3\n')
    assert.equal((await diffWith('+2\n+3\n')).dir, page.init.dir)
  })

  test('the reviewer adds a worktree, out of those the project has', async t => {
    const session = await openSession(t)
    const { agent, git, home, dir, get } = session
    const [tree, gone] = [join(home, 'tree'), join(home, 'gone')]
    git('worktree', 'add', '-q', '-b', 'other', tree)
    git('worktree', 'add', '-q', gone)
    await rm(gone, { recursive: true })
    await writeFile(join(tree, 'a.ts'), 'one\ntwo\nIII\n')
    await writeFile(join(tree, 'b.ts'), 'b\n')
    const { page } = await reviewing(session)
    const { worktrees } = page.init.worktrees.length ? page.init : await page.next('worktrees')
    const named = (worktrees: Message[]) => Promise.all(worktrees.map(async ({ dir, branch }) => [await realpath(dir), branch]))
    assert.deepEqual(await named(worktrees), [[dir, 'main'], [tree, 'other']])
    assert.deepEqual(await (await get('/api/worktrees')).json(), { changes: { [worktrees[1].dir]: 2 } })

    page.send({ type: 'open_folder', dir: worktrees[1].dir })
    const added = await page.next('folder')
    assert.deepEqual([added.dir, added.branch, added.base], [worktrees[1].dir, 'other', null])
    assert.match(added.diff, /^-three\n\+III$/m)

    // The agent may never have worked there, so each comment says who opened it.
    const note = "The user opened this folder from the page, not you. It's on branch other."
    const told = async () => {
      const { dir, dir_note } = (await agent.next(CHANNEL)).meta
      return { dir, dir_note }
    }
    await page.submit({ type: 'general', dir: added.dir, text: 'And this?' })
    assert.deepEqual(await told(), { dir: added.dir, dir_note: note })
    const { thread } = await page.next('thread')
    await page.submit({ type: 'thread_reply', thread_id: thread.id, text: 'Or this?' })
    assert.deepEqual(await told(), { dir: added.dir, dir_note: note })
    await page.submit({ type: 'comment', dir: added.dir, file: 'a.ts', line: 0, text: 'Why?' })
    assert.deepEqual(await told(), { dir: added.dir, dir_note: note })
    await page.submit({ type: 'general', dir: worktrees[0].dir, text: 'And here?' })
    assert.deepEqual(await told(), { dir: worktrees[0].dir, dir_note: undefined })
    assert.equal((await agent.call('get_url')).split(note).length, 2)
    assert.deepEqual(await (await get('/api/worktrees')).json(), { changes: {} })

    // One made during the review is offered too, and nothing else is taken.
    git('worktree', 'add', '-q', '--detach', join(home, 'look'))
    const { worktrees: more } = await page.next('worktrees')
    assert.deepEqual((await named(more)).toSorted(), [[dir, 'main'], [join(home, 'look'), null], [tree, 'other']].toSorted())
    page.send({ type: 'open_folder', dir: home })
    assert.deepEqual(await page.next('folder_error'), { type: 'folder_error', dir: home, error: 'the worktree has gone' })
    page.send({ type: 'open_folder', dir: added.dir })
    assert.match((await page.next('folder_error')).error, /tree is already open$/)

    // Git still lists a worktree when another project has its path, and takes what's left of one inside another for part of that.
    const look = more.find((worktree: Message) => worktree.branch === null)
    await rm(look.dir, { recursive: true })
    git('clone', '-q', '.', look.dir)
    assert.deepEqual(await (await get('/api/worktrees')).json(), { changes: { [look.dir]: null } })
    page.send({ type: 'open_folder', dir: look.dir })
    assert.equal((await page.next('folder_error')).error, 'the worktree has gone')
    git('worktree', 'add', '-q', 'inside')
    const inside = (await page.next('worktrees')).worktrees.find((worktree: Message) => worktree.branch === 'inside')
    await rm(join(dir, 'inside', '.git'))
    page.send({ type: 'open_folder', dir: inside.dir })
    assert.equal((await page.next('folder_error')).error, 'the worktree has gone')
  })

  test('an agent says which folder it means, unless its call does already', async t => {
    const session = await openSession(t)
    const { agent, git, home, start } = session
    const { page } = await reviewing(session)
    const tree = join(home, 'tree')
    git('worktree', 'add', '-q', '-b', 'other', tree)
    await writeFile(join(tree, 'a.ts'), 'one\ntwo\nIII\n')
    await start({ dir: tree })
    const { dir } = await page.next('folder')

    const on3 = { file: 'a.ts', line: 3, text: 'Why?' }
    assert.match(await agent.call('comment', on3), /^error: several folders are open, so say which one with dir: .*project and .*tree$/)
    assert.match(await agent.call('comment', { ...on3, dir: home }), /^error: .* isn't open, only .*call start with it as dir$/)
    assert.match(await agent.call('comment', { ...on3, dir: '../tree' }), /right 3: III$/)
    assert.match(await agent.call('comment', { ...on3, file: join(tree, 'a.ts') }), /^Started thread t_2 on a\.ts:\nright 3: III$/)
    assert.match(await agent.call('comment', { ...on3, dir: 'sub' }), /^error: .*sub isn't open/)
    for (const id of ['t_1', 't_2']) assert.deepEqual(await page.next('thread').then(({ thread }) => [thread.id, thread.dir]), [id, dir])

    await page.submit({ type: 'thread_reply', thread_id: 't_2', text: 'Because' })
    assert.equal((await agent.next(CHANNEL)).meta.dir, dir)

    // A thread knows its folder, and so does a drawing that's drawn again.
    assert.match(await agent.call('show_context', { file: 'a.ts' }), /^error: several folders/)
    const drawn = agent.call('show_context', { file: 'a.ts', thread_id: 't_1' })
    const { drawing } = await page.next('drawing')
    page.send({ type: 'drawing_report', version: drawing.version, width: 800, problems: [] })
    await drawn
    assert.deepEqual([drawing.dir, drawing.code.sources['a.ts'].text], [dir, 'one\ntwo\nIII\n'])
    const file = join(home, 'sketch.html')
    await writeFile(file, '<div data-code="a.ts"></div>')
    for (const args of [{ dir: '../tree' }, {}, { file: '../sketch.html' }]) {
      const redrawn = agent.call('draw', { file, title: 'Sketch', ...args })
      const { drawing } = await page.next('drawing')
      page.send({ type: 'drawing_report', version: drawing.version, width: 800, problems: [] })
      await redrawn
      assert.equal(drawing.dir, dir)
    }
    // A path that means another file in each folder doesn't say which.
    await writeFile(join(home, 'project/.git/inside.html'), '<p>Shapes</p>')
    const inside = agent.call('draw', { file: '.git/inside.html', title: 'Inside', dir: '.' })
    page.send({ type: 'drawing_report', version: (await page.next('drawing')).drawing.version, width: 800, problems: [] })
    await inside
    assert.match(await agent.call('draw', { file: '.git/inside.html', title: 'Inside' }), /^error: several folders/)
    await page.submit({ type: 'general', text: 'Draw it' })
    const { meta: { thread_id } } = await agent.next(CHANNEL)
    assert.match(await agent.call('draw', { file, title: 'Sketch', thread_id }), /^error: several folders/)

    // Its code follows that folder's edits.
    await writeFile(join(tree, 'a.ts'), 'one\ntwo\nthird\n')
    const edited = await page.next('diff')
    assert.deepEqual([edited.dir, Object.keys(edited.code).length], [dir, 2])
  })

  test('a page opened later starts from the diff and the code as they are by then', async t => {
    const session = await openSession(t)
    const { git, write, start, openPage } = session
    await start()
    await session.agent.call('show_context', { file: 'a.ts', startLine: 3, endLine: 3 })
    const page = await openPage()
    await write('a.ts', 'zero\none\ntwo\nthree\n')
    await page.next('diff')
    const { diff, drawings: [drawing] } = (await openPage()).init
    assert.match(diff, /^\+zero$/m)
    assert.deepEqual(Object.values<any>(drawing.code.excerpts).map(({ range }) => range), [[4, 4]])

    git('commit', '-q', '-a', '-m', 'count from zero')
    assert.equal((await page.next('diff')).diff, '')
    assert.equal((await openPage()).init.from, git('rev-parse', 'HEAD'))
  })

  test('the page says when the diff fails, after a reload too, until it works again', async t => {
    const session = await openSession(t)
    const { page } = await reviewing(session)
    assert.deepEqual(page.init.poll, { everyMs: 500, error: null })
    const head = join(session.dir, '.git/HEAD')
    const works = await readFile(head)
    await writeFile(head, 'nowhere')
    // A slow machine also hears that polling has slowed down.
    const nextError = async (failing: boolean) => {
      for (;;) {
        const { error } = await page.next('poll')
        if ((error !== null) === failing) return error
      }
    }
    const error = await nextError(true)
    assert.match(error, /^Command failed: git /)
    assert.equal((await session.openPage()).init.poll.error, error)
    await writeFile(head, works)
    await nextError(false)
  })

  test('the page can fetch the whole of a changed file, and no other', async t => {
    const session = await openSession(t)
    const { page } = await reviewing(session)
    const [, before, after] = /^index (\w+)\.\.(\w+)/m.exec(page.init.diff)!
    assert.deepEqual(await (await session.get(`/api/blob/${after}`)).json(), { text: 'one\n2\nthree\n' })
    assert.equal((await session.get(`/api/blob/${before}`)).status, 404)
  })

  test('a comment reaches Claude Code as one channel message', async t => {
    const session = await openSession(t)
    const { agent } = session
    const { page } = await reviewing(session)
    assert.deepEqual(Object.keys(await page.submit(onLine2('Why?'))), ['type', 'client_id'])
    assert.deepEqual(await agent.next(CHANNEL), {
      type: CHANNEL,
      content: 'Why?',
      meta: { type: 'inline', file: 'a.ts', line: '2', side: 'right', code: '2', thread_id: 't_1', message_id: '1' }
    })
    assert.match(await pending(agent), /Why\?/)
    await agent.call('reply', { thread_id: 't_1', message_id: '1', text: 'Because.' })
    assert.equal(await pending(agent), '(no pending comments)')
    assert.deepEqual([agent.count(CHANNEL), agent.count(UPDATED)], [0, 0])
  })

  test('a comment reaches a client that subscribes as an update, and waits to be answered', async t => {
    const session = await openSession(t, { client: 'subscriber' })
    const { agent } = session
    await agent.client.subscribeResource(PENDING)
    const { report, page } = await reviewing(session)
    assert.match(report, /Comments should reach you by themselves/)
    await page.submit(onLine2('Why?'))
    assert.equal((await agent.next(UPDATED)).uri, PENDING.uri)
    // Reading takes nothing away, so a client that loses an answer can read again.
    for (let i = 0; i < 2; i++) assert.match(await pending(agent), /^<channel source="marginalia" type="inline" file="a\.ts" .*>\nWhy\?\n<\/channel>$/)
    await agent.call('reply', { thread_id: 't_1', message_id: '1', text: 'Because.' })
    assert.equal(await pending(agent), '(no pending comments)')
    assert.deepEqual([agent.count(CHANNEL), agent.count(UPDATED)], [0, 0])
  })

  test('without channels, a command that waits ends with each comment and names the next', async t => {
    const session = await openSession(t, { env: { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' } })
    const { agent } = session
    const { report, page } = await reviewing(session)
    const run = async (from: string) => (await fetch(/^curl -sS (\S+)$/m.exec(from)![1]!)).text()

    const first = run(report)
    await until('the command is waiting', async () => /you have waiting/.test(await agent.call('get_url')))
    await page.submit(onLine2('Why?'))
    const answer = await first
    assert.match(answer, /message_id="1".*>\nWhy\?\n/)

    // The first is still unanswered, but the command says that it arrived.
    const second = run(answer)
    await page.submit(onLine2('And this?'))
    assert.match(await second, /^<channel [^>]*message_id="2".*>\nAnd this\?\n/)
    await agent.call('get_url')
    assert.equal(agent.count(CHANNEL), 0)
  })

  test('a comment wakes Codex, which fetches it with any that came after', { skip: process.platform === 'win32' }, async t => {
    const codex = fakeCodex(t)
    const session = await openSession(t, { client: 'codex-mcp-client', meta: { threadId: 'thread-1' }, env: { PATH: codex.path } })
    const { agent } = session
    const { report, page } = await reviewing(session)
    assert.match(report, /\n\nComments should reach you by themselves/)
    assert.equal(page.init.pickup.ask, false)

    const nudge = '--thread thread-1 --message I commented in marginalia. Call poll_comments and answer there.'
    await page.submit(onLine2('Why 2?'))
    await until('Codex has been woken', async () => codex.queued().length > 0)
    await page.submit({ type: 'general', text: 'Nice.' })
    // Codex is slower to answer this than to take a message, so a second would be noted by now.
    await agent.call('get_url')
    assert.deepEqual(codex.queued(), [nudge])
    assert.match(await agent.call('poll_comments'), /Why 2\?\n[^]*Nice\.\n/)

    await page.submit({ type: 'general', text: 'One more thing.' })
    await until('Codex has been woken again', async () => codex.queued().length > 1)
    assert.deepEqual(codex.queued(), [nudge, nudge])
    assert.equal(agent.count(CHANNEL), 0)
  })

  test("the reviewer has to ask a Codex that can't be woken, until it can", { skip: process.platform === 'win32' }, async t => {
    const codex = fakeCodex(t)
    const session = await openSession(t, { client: 'codex-mcp-client', meta: { threadId: 'thread-1' }, env: { PATH: codex.path } })
    const { agent, start, openPage } = session
    const { page } = await reviewing(session)
    codex.become('refusing')
    await page.submit({ type: 'general', text: 'First.' })
    assert.equal((await page.next('pickup')).ask, true)
    assert.match(await agent.call('get_url'), /Comments won't reach you by themselves: marginalia couldn't wake/)

    codex.become('working')
    await page.submit({ type: 'general', text: 'Second.' })
    assert.equal((await page.next('pickup')).ask, false)
    assert.match(await agent.call('get_url'), /Comments should reach you by themselves/)
    assert.match(await agent.call('poll_comments'), /First\.\n[^]*Second\.\n/)

    for (const state of ['old', 'hanging'] as const) {
      codex.become(state)
      await agent.call('stop')
      assert.match(await start(), /Comments won't reach you by themselves: marginalia couldn't wake/, state)
      assert.equal((await openPage()).init.pickup.ask, true, state)
    }
  })

  test('a wakeup that fails counts for more than a check that passes after it', { skip: process.platform === 'win32' }, async t => {
    const codex = fakeCodex(t)
    const session = await openSession(t, { client: 'codex-mcp-client', meta: { threadId: 'thread-1' }, env: { PATH: codex.path } })
    const { agent, openPage } = session
    const { page } = await reviewing(session)
    codex.become('refusing')
    const before = codex.checks()
    const answer = agent.call('get_url')
    await until('codex is being checked', async () => codex.checks() > before)
    await page.submit({ type: 'general', text: 'Anyone?' })
    assert.equal((await page.next('pickup')).ask, true)
    assert.match(await answer, /Comments won't reach you by themselves/)
    assert.equal((await openPage()).init.pickup.ask, true)
  })

  test('a comment made before Codex has said which thread it is wakes it once it has', { skip: process.platform === 'win32' }, async t => {
    const codex = fakeCodex(t)
    const session = await openSession(t, { client: 'codex-mcp-client', env: { PATH: codex.path } })
    const { agent } = session
    const { page } = await reviewing(session)
    await page.submit({ type: 'general', text: 'First.' })
    agent.meta = { threadId: 'thread-1' }
    assert.match(await agent.call('get_url'), /Comments should reach you by themselves/)
    await until('Codex has been woken', async () => codex.queued().length > 0)
    assert.equal(agent.count(CHANNEL), 0)
  })

  test('the page stops saying to ask once Codex has said which thread it is, whatever it called', { skip: process.platform === 'win32' }, async t => {
    const codex = fakeCodex(t)
    const session = await openSession(t, { client: 'codex-mcp-client', env: { PATH: codex.path } })
    const { agent } = session
    const { page } = await reviewing(session)
    assert.equal(page.init.pickup.ask, true)
    agent.meta = { threadId: 'thread-1' }
    await agent.call('poll_comments')
    assert.equal((await page.next('pickup')).ask, false)
  })

  test('the reviewer still has to ask while a wakeup is tried again', { skip: process.platform === 'win32' }, async t => {
    const codex = fakeCodex(t)
    const session = await openSession(t, { client: 'codex-mcp-client', meta: { threadId: 'thread-1' }, env: { PATH: codex.path } })
    const { agent, openPage } = session
    const { page } = await reviewing(session)
    codex.become('refusing')
    await page.submit({ type: 'general', text: 'First.' })
    assert.equal((await page.next('pickup')).ask, true)

    codex.become('stalling')
    await page.submit({ type: 'general', text: 'Second.' })
    assert.match(await agent.call('get_url'), /Comments won't reach you by themselves/)
    assert.equal((await openPage()).init.pickup.ask, true)
  })

  test("Codex isn't woken for a comment it was told of while subscribed", { skip: process.platform === 'win32' }, async t => {
    const codex = fakeCodex(t)
    const session = await openSession(t, { client: 'codex-mcp-client', env: { PATH: codex.path } })
    const { agent } = session
    const { page } = await reviewing(session)
    await agent.client.subscribeResource(PENDING)
    await page.submit({ type: 'general', text: 'First.' })
    await agent.next(UPDATED)
    await agent.client.unsubscribeResource(PENDING)

    agent.meta = { threadId: 'thread-1' }
    await agent.call('get_url')
    // Codex is slower to answer this than to take a message, so one sent after the first call would be noted by now.
    await agent.call('get_url')
    assert.deepEqual(codex.queued(), [])
  })

  test('a comment made before Codex has said which thread it is reaches it by a subscription that comes first', { skip: process.platform === 'win32' }, async t => {
    const codex = fakeCodex(t)
    const session = await openSession(t, { client: 'codex-mcp-client', env: { PATH: codex.path } })
    const { agent } = session
    const { page } = await reviewing(session)
    await page.submit({ type: 'general', text: 'First.' })
    await agent.client.subscribeResource(PENDING)
    await agent.next(UPDATED)

    agent.meta = { threadId: 'thread-1' }
    await agent.call('get_url')
    await agent.client.unsubscribeResource(PENDING)
    // Codex is slower to answer this than to take a message, so one sent by then would be noted by now.
    await agent.call('get_url')
    assert.deepEqual(codex.queued(), [])
  })

  test('subscribing counts for more than a check that began before it', { skip: process.platform === 'win32' }, async t => {
    const codex = fakeCodex(t)
    const session = await openSession(t, { client: 'codex-mcp-client', meta: { threadId: 'thread-1' }, env: { PATH: codex.path } })
    const { agent, openPage } = session
    const { page } = await reviewing(session)
    codex.become('refusing')
    await page.submit({ type: 'general', text: 'Anyone?' })
    assert.equal((await page.next('pickup')).ask, true)

    const before = codex.checks()
    const answer = agent.call('get_url')
    await until('codex is being checked', async () => codex.checks() > before)
    await agent.client.subscribeResource(PENDING)
    assert.match(await answer, /Comments should reach you by themselves/)
    assert.equal((await openPage()).init.pickup.ask, false)
  })

  test('Codex is woken again after a spell of subscribing to comments', { skip: process.platform === 'win32' }, async t => {
    const codex = fakeCodex(t)
    const session = await openSession(t, { client: 'codex-mcp-client', meta: { threadId: 'thread-1' }, env: { PATH: codex.path } })
    const { agent } = session
    const { page } = await reviewing(session)
    await page.submit({ type: 'general', text: 'First.' })
    await until('Codex has been woken', async () => codex.queued().length > 0)
    await agent.call('poll_comments')

    await agent.client.subscribeResource(PENDING)
    await page.submit({ type: 'general', text: 'Second.' })
    await agent.next(UPDATED)
    await agent.client.unsubscribeResource(PENDING)
    await page.submit({ type: 'general', text: 'Third.' })
    await until('Codex has been woken again', async () => codex.queued().length > 1)
  })

  test('only the tools that start and stop a review leave Codex to ask the user first', async t => {
    const { agent } = await openSession(t, { client: 'codex-mcp-client' })
    const { tools } = await agent.client.listTools()
    const asks = tools.filter(({ annotations }) => annotations?.destructiveHint !== false || annotations.openWorldHint !== false)
    assert.deepEqual(asks.map(({ name }) => name), ['start', 'stop'])
  })

  test('a client that has to be asked polls for comments, and the page says so', async t => {
    const session = await openSession(t, { client: 'poller' })
    const { report, page } = await reviewing(session)
    assert.match(report, /Comments won't reach you by themselves: .* call poll_comments/)
    assert.equal(page.init.pickup.ask, true)
    await page.submit(onLine2('Why?'))
    assert.match(await session.agent.call('poll_comments'), /^<channel [^>]*>\nWhy\?\n<\/channel>$/)
    assert.equal(await session.agent.call('poll_comments'), '(no pending comments)')
  })

  test('a thread goes back and forth in every tab, and a reload shows it as it was', async t => {
    const session = await openSession(t)
    const { agent } = session
    const { page } = await reviewing(session)
    const other = await session.openPage()
    const said = ({ thread }: Message) => thread.messages.map(({ from, text }: Message) => `${from}: ${text}`)

    await page.submit(onLine2('Why?'))
    for (const tab of [page, other]) assert.deepEqual(said(await tab.next('thread')), ['user: Why?'])
    await agent.next(CHANNEL)

    await agent.call('reply', { thread_id: 't_1', message_id: '1', text: 'Looking.', ephemeral: true })
    for (const tab of [page, other]) assert.equal((await tab.next('reply')).text, 'Looking.')
    await agent.call('reply', { thread_id: 't_1', message_id: '1', text: 'Because.' })
    for (const tab of [page, other]) assert.deepEqual(said(await tab.next('thread')), ['user: Why?', 'assistant: Because.'])

    await other.submit({ type: 'thread_reply', thread_id: 't_1', text: 'I see.' })
    const { content, meta } = await agent.next(CHANNEL)
    assert.deepEqual([content, meta], ['I see.', { type: 'thread_reply', thread_id: 't_1', message_id: '2' }])
    await page.next('thread')
    other.send({ type: 'resolve', thread_id: 't_1', resolved: true })
    assert.equal((await page.next('thread')).thread.resolved, true)

    const { threads: [thread] } = (await session.openPage()).init
    assert.deepEqual([thread.resolved, thread.anchor.line, said({ type: 'thread', thread })],
      [true, 2, ['user: Why?', 'assistant: Because.', 'user: I see.']])
  })

  test('a commit puts away the threads on what it took, and a message brings one back', async t => {
    const session = await openSession(t)
    const { agent, git, write } = session
    await write('a.ts', 'one\n2\nthree\n')
    await write('b.ts', 'b\n')
    await session.start()
    const page = await session.openPage()
    for (const file of ['a.ts', 'b.ts']) {
      await page.submit({ type: 'comment', file, line: 0, text: `Why ${file}?` })
      const { thread } = await page.next('thread')
      await agent.call('reply', { thread_id: thread.id, message_id: thread.id.slice(2), text: 'Because' })
      await page.next('thread')
    }

    await editAndUndo(session, page)
    git('commit', '-q', '-m', 'change a', 'a.ts')
    const { threads: [left], earlier } = await page.next('threads')
    const [commit] = earlier
    assert.deepEqual([left.id, commit], ['t_2', { hash: git('rev-parse', 'HEAD'), subject: 'change a', at: commit.at, threads: ['t_1'] }])
    // The threads come first, for the page to open the lines they're on as it draws the diff.
    assert.doesNotMatch((await page.next('diff')).diff, /a\.ts/)
    const { init } = await session.openPage()
    assert.deepEqual([init.threads, init.earlier], [[left], earlier])
    // From a page that hasn't heard yet.
    page.send({ type: 'resolve', thread_id: 't_1', resolved: true })
    const fetchEarlier = async () => (await (await session.get(`/api/earlier/${commit.hash}`)).json()).threads
    assert.deepEqual((await fetchEarlier()).map(({ messages }: Message) => messages.map(({ text }: Message) => text)), [['Why a.ts?', 'Because']])

    await page.submit({ type: 'thread_reply', thread_id: 't_1', text: 'Are you sure?' })
    assert.equal((await page.next('thread')).thread.messages.length, 3)
    assert.equal(page.count('thread'), 0)
    assert.deepEqual(await fetchEarlier(), [])
    assert.deepEqual((await session.openPage()).init.threads.map(({ id }: Message) => id), ['t_1', 't_2'])
  })

  test('the agent hears once, with whatever it does next, which threads a commit put away unresolved', async t => {
    const session = await openSession(t)
    const { agent, git, write } = session
    await write('a.ts', 'one\n2\nthree\n')
    await session.start()
    const page = await session.openPage()
    await agent.call('comment', { file: 'a.ts', line: 2, text: 'Is this\nstill counted?' })
    for (const [id, message_id] of [['t_2', '1'], ['t_3', '2']] as const) {
      await page.submit({ type: 'comment', file: 'a.ts', line: 0, text: 'Why 2?' })
      const said = await agent.call('reply', { thread_id: id, message_id, text: 'It reads better' })
      assert.equal(said, `replied to ${id} through message ${message_id}`)
    }
    page.send({ type: 'resolve', thread_id: 't_3', resolved: true })
    await editAndUndo(session, page)
    git('commit', '-q', '-a', '-m', 'change a')
    await page.next('threads')

    // The commit alone tells the agent nothing. The next comment has only what the reviewer wrote.
    await page.submit({ type: 'general', text: 'What next?' })
    assert.equal((await agent.next(CHANNEL)).content, 'Why 2?')
    assert.equal((await agent.next(CHANNEL)).content, 'Why 2?')
    assert.equal((await agent.next(CHANNEL)).content, 'What next?')
    assert.equal(agent.count(CHANNEL), 0)
    const reply = () => agent.call('reply', { thread_id: 't_4', message_id: '3', text: 'Looking', ephemeral: true })
    const [done, , ...left] = (await reply()).split('\n').filter(Boolean)
    assert.equal(done, 'replied to t_4 through message 3 (ephemeral)')
    assert.deepEqual(left.slice(0, 2), ['- t_1 on a.ts, which you started: "Is this still counted?"', '- t_2 on a.ts, where you answered: "It reads better"'])
    assert.equal(left.length, 3)
    assert.equal(await reply(), 'replied to t_4 through message 3 (ephemeral)')
  })

  test('a thread that was put away comes back whole when the agent says it is on to something', async t => {
    const session = await openSession(t)
    const { agent, git, write } = session
    await write('a.ts', 'one\n2\nthree\n')
    await session.start()
    const page = await session.openPage()
    await page.submit({ type: 'general', text: 'Is this right?' })
    await page.next('thread')
    await agent.call('reply', { thread_id: 't_1', message_id: '1', text: 'Yes' })
    await page.next('thread')
    await editAndUndo(session, page)
    git('commit', '-q', '-a', '-m', 'change a')
    assert.deepEqual((await page.next('threads')).threads, [])

    await agent.call('reply', { thread_id: 't_1', message_id: '1', text: 'On second thoughts, checking', ephemeral: true })
    assert.equal((await page.next('thread')).thread.messages.length, 2)
    assert.equal((await page.next('reply')).thread_id, 't_1')
  })

  test('a comment sent again after a lost connection is taken once, and one that has no place is refused', async t => {
    const session = await openSession(t)
    const { agent } = session
    const { page } = await reviewing(session)
    await page.submit({ type: 'general', text: 'Nice.' }, 'c1')
    assert.equal((await (await session.openPage()).submit({ type: 'general', text: 'Nice.' }, 'c1')).error, undefined)
    assert.deepEqual((await agent.next(CHANNEL)).meta, { type: 'general', thread_id: 't_1', message_id: '1' })

    assert.match((await page.submit({ type: 'thread_reply', thread_id: 't_9', text: 'Hm.' })).error, /isn't in the current review/)
    assert.equal((await session.openPage()).init.threads.length, 1)
    assert.equal(agent.count(CHANNEL), 0)
  })

  test('the agent starts a thread on a line, and the answer comes back to it', async t => {
    const session = await openSession(t)
    const { agent } = session
    const { page } = await reviewing(session)
    assert.equal(await agent.call('comment', { file: 'a.ts', line: 2, side: 'left', text: 'Still needed?' }), 'Started thread t_1 on a.ts:\nleft 2: two')
    const { thread } = await page.next('thread')
    assert.deepEqual([thread.file, thread.side, thread.anchor.line, thread.messages[0].from], ['a.ts', 'left', 2, 'assistant'])
    assert.equal(await pending(agent), '(no pending comments)')

    await page.submit({ type: 'thread_reply', thread_id: 't_1', text: 'No.' })
    const { content, meta } = await agent.next(CHANNEL)
    assert.deepEqual([content, meta.thread_id], ['No.', 't_1'])
  })

  test('a thread on a line just written comes after the diff that has it', async t => {
    const session = await openSession(t)
    const { page } = await reviewing(session)
    await session.write('a.ts', 'zero\none\n2\nthree\n')
    await session.agent.call('comment', { file: 'a.ts', line: 1, text: 'Needed?' })
    await page.next('thread')
    assert.equal(page.count('diff'), 1)
  })

  test('a drawing opens in the page, reports back, and follows the code it shows', async t => {
    const session = await openSession(t)
    const { agent, home, write } = session
    const { page } = await reviewing(session)
    const file = join(home, 'drawing.html')
    await writeFile(file, '<h1>Counting</h1><div data-code="a.ts:3"></div>')

    const drawn = agent.call('draw', { file, title: 'Counting' })
    const { drawing, open } = await page.next('drawing')
    assert.deepEqual([drawing.title, open], ['Counting', true])
    page.send({ type: 'drawing_report', version: drawing.version, width: 900, problems: ['A label is cut off'] })
    assert.match(await drawn, /drawn 900px wide\. Fix these, then draw it again:\n- A label is cut off$/)

    // The page matches the code to the diff, so one message has to bring both.
    await write('a.ts', 'zero\none\n2\nthree\n')
    const { diff, code } = await page.next('diff')
    assert.match(diff, /^\+zero$/m)
    assert.equal(code[drawing.id].version, drawing.version)
    assert.deepEqual(Object.values<any>(code[drawing.id].code.excerpts).map(({ range }) => range), [[4, 4]])

    await page.submit({ type: 'general', drawing: drawing.id, text: 'Why three?' })
    assert.equal((await agent.next(CHANNEL)).meta.drawing, file)
    page.send({ type: 'close_drawing', id: drawing.id, closed: true })
    assert.deepEqual(await page.next('drawing_closed'), { type: 'drawing_closed', id: drawing.id, closed: true })
    const { drawings, threads } = (await session.openPage()).init
    assert.deepEqual([drawings[0].closed, threads[0].drawing], [true, { id: drawing.id, title: 'Counting' }])
  })

  // Half a character can make a client refuse the message it's in, and a comment that was polled is gone.
  test('no emoji is cut in half on its way to the agent', async t => {
    const session = await openSession(t, { client: 'codex' })
    const { agent, home } = session
    const { page } = await reviewing(session)
    const long = (length: number) => `${'x'.repeat(length - 1)}\u{1f600}${'y'.repeat(length)}`
    await page.submit({ ...onLine2('Too long?'), anchor: { line: 2, text: long(1000), before: ['one'], after: ['three'] } })
    const comment = await agent.call('poll_comments')
    assert.match(comment, /x{999}.\.\.\." message_id="1">\nToo long\?\n/)
    assert.ok(comment.isWellFormed())

    const file = join(home, 'drawing.html')
    await writeFile(file, '<h1>Counting</h1>')
    const drawn = agent.call('draw', { file, title: 'Counting' })
    const { drawing } = await page.next('drawing')
    // The frame cuts the labels it quotes, so a problem may arrive with half a character.
    page.send({ type: 'drawing_report', version: drawing.version, width: 900, problems: [long(300), 'A \ud83d is cut off'] })
    const report = await drawn
    assert.match(report, /\n- x{299}.\n- A . is cut off$/)
    assert.ok(report.isWellFormed())
  })

  test('code shown to answer a comment is linked from its thread', async t => {
    const session = await openSession(t)
    const { page } = await reviewing(session)
    await page.submit(onLine2('What was it?'))
    await page.next('thread')
    const shown = session.agent.call('show_context', { file: 'a.ts', ref: 'HEAD', thread_id: 't_1' })
    const { drawing, open } = await page.next('drawing')
    // It would cover the thread the reviewer is reading.
    assert.equal(open, false)
    assert.deepEqual(Object.values<any>(drawing.code.sources).map(({ text }) => text), ['one\ntwo\nthree\n'])
    page.send({ type: 'drawing_report', version: drawing.version, width: 900, problems: [] })
    assert.match(await shown, /found no problems/)
    assert.deepEqual((await page.next('thread')).thread.messages.at(-1).drawing, { id: drawing.id, title: 'a.ts@HEAD' })
  })

  test("the reviewer answers the agent's permission prompt from the page", async t => {
    const session = await openSession(t)
    const { page } = await reviewing(session)
    const prompt = { request_id: 'r1', tool_name: 'Bash', description: 'Run the tests', input_preview: 'npm test' }
    await session.agent.client.notification({ method: `${CHANNEL}/permission_request`, params: prompt })
    assert.deepEqual(await page.next('permission'), { type: 'permission', ...prompt })
    page.send({ type: 'permission_verdict', request_id: 'r1', behavior: 'allow' })
    assert.deepEqual(await session.agent.next(`${CHANNEL}/permission`), { type: `${CHANNEL}/permission`, request_id: 'r1', behavior: 'allow' })
  })
})
