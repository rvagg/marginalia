import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { request } from 'node:http'
import { connect, createServer, type AddressInfo } from 'node:net'
import { execFileSync } from 'node:child_process'
import { glob, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { WebSocket } from 'ws'
import { goneWithin, hangingGit } from './test-util/hanging-git.js'
import { openSession, SERVER } from './test-util/session.js'
import { closeWithin, watchParentDisconnect } from './lifecycle.js'

test('parent stdio failure triggers one disconnect', () => {
  for (const failedStream of ['input', 'output', 'errorOutput'] as const) {
    const input = new PassThrough()
    const output = new PassThrough()
    const errorOutput = new PassThrough()
    const reasons: string[] = []

    watchParentDisconnect(input, output, errorOutput, reason => { reasons.push(reason) })
    const stream = { input, output, errorOutput }[failedStream]
    stream.emit('error', new Error(`${failedStream} disconnected`))

    input.emit('end')
    input.emit('close')
    assert.deepEqual(reasons, [{ input: 'stdin failed', output: 'stdout failed', errorOutput: 'stderr failed' }[failedStream]], failedStream)
  }
})

test('already closed parent input disconnects synchronously', () => {
  const input = new PassThrough()
  input.destroy()
  let disconnects = 0

  watchParentDisconnect(input, new PassThrough(), new PassThrough(), () => { disconnects++ })

  assert.equal(disconnects, 1)
})

test('closing a server cuts off a connection that stays open', async t => {
  const server = createServer({ allowHalfOpen: true }, socket => { socket.on('error', () => {}).resume() })
  const close = closeWithin(server, 100)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const socket = connect((server.address() as AddressInfo).port, '127.0.0.1')
  t.after(() => {
    socket.destroy()
    server.close()
  })
  await once(server, 'connection')
  const cutOff = once(socket.resume(), 'close')
  await close()
  await cutOff
})

// A real server process, ready once it has answered MCP initialize.
async function spawnServer(options: { cwd?: string, env?: NodeJS.ProcessEnv } = {}) {
  const child = spawn(process.execPath, [SERVER], { ...options, stdio: 'pipe' })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk })
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } } }) + '\n')
  await once(child.stdout, 'data')
  const exited = once(child, 'exit') as Promise<[number | null, NodeJS.Signals | null]>
  return { child, exited, stderr: () => stderr }
}

test('a signal is logged and still kills the server by that signal', { skip: process.platform === 'win32' }, async () => {
  const { child, exited, stderr } = await spawnServer()
  child.kill('SIGTERM')
  assert.deepEqual(await exited, [null, 'SIGTERM'])
  assert.match(stderr(), /marginalia: exiting: SIGTERM\n/)
})

test('closing stdin is logged and exits cleanly', async () => {
  const { child, exited, stderr } = await spawnServer()
  child.stdin.end()
  assert.deepEqual(await exited, [0, null])
  assert.match(stderr(), /marginalia: exiting: parent closed stdin\n/)
})

test('a browser on another machine needs the token', async t => {
  const { start } = await openSession(t, { env: { MARGINALIA_TOKEN: 'secret-token-1234' } })
  const { port } = new URL(/http:\S+/.exec(await start())![0])
  const status = (headers = {}) => new Promise((resolve, reject) => {
    request({ port, path: '/api/access', headers: { host: `192.168.1.5:${port}`, ...headers } }, res => { res.resume(); resolve(res.statusCode) }).on('error', reject).end()
  })
  assert.deepEqual([await status(), await status({ authorization: 'Bearer secret-token-1234' })], [403, 204])
})

test('an idle review stops, says why, and starts again', async t => {
  const { agent, start, openPage, get } = await openSession(t, { env: { MARGINALIA_IDLE_STOP: '1s' } })
  await start({ title: 'Idle' })
  const first = await openPage()
  const waiting = get('/api/wait').then(res => res.text())
  await first.closed
  assert.match(await waiting, /^The review of .+ has stopped after 1 second without activity\. Don't run this command again\./)
  assert.deepEqual(await first.next('stopped'), { type: 'stopped', why: 'after 1 second without activity' })
  assert.match(await agent.call('get_url'), /^marginalia is not running: the review of .+ stopped just now after 1 second without activity\./)
  assert.match(await agent.call('poll_comments'), /stopped just now after 1 second without activity/)

  await start()
  const { init } = await openPage()
  assert.equal(init.title, 'Idle')
  assert.notEqual(init.instance, first.init.instance)
})

/** Open a page that never answers the goodbye, so its review takes the whole of its second to stop. */
async function openDeafPage(t: TestContext, url: string): Promise<void> {
  const page = new WebSocket(url.replace(/^http/, 'ws'), ['marginalia'])
  t.after(() => { page.terminate() })
  page.on('error', () => {})
  await once(page, 'message')
  page.pause()
}

const urlIn = (report: string) => /http:\S+/.exec(report)![0]
// A port that has just been let go can be given out again, so two reviews can have had the same address.
const answering = async (urls: string[]) => {
  const ok = await Promise.all(urls.map(url => fetch(url).then(({ ok }) => ok, () => false)))
  return [...new Set(urls.filter((_, i) => ok[i]))]
}

test('starts and stops take turns, in the order they were asked for', async t => {
  const { agent } = await openSession(t)
  const first = urlIn(await agent.call('start'))
  await openDeafPage(t, first)
  const [stopped, started, refused] = await Promise.all([agent.call('stop'), agent.call('start'), agent.call('start')])
  assert.equal(stopped, 'marginalia stopped')
  const second = urlIn(started)
  assert.ok(refused.includes(`is already open, at ${second}`), refused)
  assert.ok((await agent.call('get_url')).includes(second))
  assert.deepEqual(await answering([first, second]), [second])

  await openDeafPage(t, second)
  const [, third, ...stops] = await Promise.all([agent.call('stop'), agent.call('start').then(urlIn), agent.call('stop'), agent.call('stop')])
  assert.equal(stops[0], 'marginalia stopped')
  assert.match(stops[1]!, /^marginalia is not running: the review of .+ stopped just now/)
  assert.deepEqual(await answering([second, third]), [])
})

test('a start or stop cancelled before its turn leaves the review alone', async t => {
  const { agent, git, home } = await openSession(t)
  const other = join(home, 'other')
  git('init', '-q', other)
  await openDeafPage(t, urlIn(await agent.call('start')))
  const restarted = [agent.call('stop'), agent.call('start')]
  const client = new AbortController()
  const cancelled = [{ name: 'start', arguments: { dir: other } }, { name: 'stop' }]
    .map(call => assert.rejects(agent.client.callTool(call, undefined, { signal: client.signal })))
  client.abort()
  await Promise.all(cancelled)
  // Its turn comes after theirs, and it leaves the review as it is.
  await agent.call('start')
  const url = urlIn((await Promise.all(restarted))[1]!)
  const report = await agent.call('get_url')
  assert.ok(report.includes(url) && !report.includes(other), report)
  assert.deepEqual(await answering([url]), [url])
})

test('a start that fails lets the next one have its turn', async t => {
  const { agent } = await openSession(t)
  const [failed, started] = await Promise.all([agent.call('start', { base: 'nowhere' }), agent.call('start')])
  assert.match(failed, /^failed to start: /)
  assert.deepEqual(await answering([urlIn(started)]), [urlIn(started)])
})

test('a review that was idle until another folder was added goes on', { skip: process.platform === 'win32' }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-slow-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const git = hangingGit(dir)
  const { agent, home, ...session } = await openSession(t, { env: { PATH: git.path, MARGINALIA_IDLE_STOP: '1s' } })
  session.git('init', '-q', join(home, 'other'))
  await agent.call('start')
  git.hangOn('add --all')
  const added = agent.call('start', { dir: '../other' })
  await git.hung()
  await delay(1200)
  git.hangOn('nothing now')
  const url = urlIn(await added)
  assert.ok((await agent.call('get_url')).includes(url))
})

// A review in a process of its own, with a git that can hang and a temporary folder to check.
async function reviewWithHangingGit(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-hang-'))
  const [repo, temp] = [join(dir, 'repo'), join(dir, 'temp')]
  await Promise.all([mkdir(repo), mkdir(temp)])
  execFileSync('git', ['init', '-q'], { cwd: repo })
  await writeFile(join(repo, 'a.txt'), 'one\n')
  const git = hangingGit(dir)
  const child = spawn(process.execPath, [SERVER], {
    cwd: repo,
    env: { ...process.env, PATH: git.path, TMPDIR: temp, MARGINALIA_AUTO_START: '1', MARGINALIA_PORT: '0', MARGINALIA_HOST: '127.0.0.1' }
  })
  const exited = once(child, 'exit') as Promise<[number | null, NodeJS.Signals | null]>
  let page: WebSocket | undefined
  t.after(async () => {
    page?.terminate()
    child.kill('SIGKILL')
    await exited
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  })
  let log = ''
  for await (const chunk of child.stderr.iterator({ destroyOnReturn: false })) {
    log += chunk
    if (/listening on \S+\n/.test(log)) break
  }
  child.stderr.resume()
  const host = /listening on (\S+)/.exec(log)![1]!
  return {
    child, exited, git, temp, host,
    async openPage() {
      page = new WebSocket(`ws://${host}`, ['marginalia'])
      await once(page, 'message')
      return page
    }
  }
}

test('marginalia exits with its agent, whatever a page or git is doing', { skip: process.platform === 'win32' }, async t => {
  const { child, exited, git, host, openPage } = await reviewWithHangingGit(t)
  const page = await openPage()
  // Never takes in the goodbye, as on a computer that has gone to sleep.
  page.pause()
  git.hangOn('for-each-ref')
  fetch(`http://${host}/api/bases?q=x`).catch(() => {})
  const hung = await git.hung()
  const closedAt = Date.now()
  child.stdin.end()
  assert.deepEqual(await exited, [0, null])
  assert.ok(Date.now() - closedAt < 4000, `took ${Date.now() - closedAt}ms`)
  assert.ok(await goneWithin(2000, hung))
})

test('marginalia exits with its agent while a start waits for git', { skip: process.platform === 'win32' }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-hang-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  const git = hangingGit(dir)
  git.hangOn('add --all')
  const { child, exited } = await spawnServer({ cwd: dir, env: { ...process.env, PATH: git.path, MARGINALIA_AUTO_START: '1' } })
  t.after(() => { child.kill('SIGKILL') })
  const hung = await git.hung()
  const closedAt = Date.now()
  child.stdin.end()
  assert.deepEqual(await exited, [0, null])
  assert.ok(Date.now() - closedAt < 4000, `took ${Date.now() - closedAt}ms`)
  assert.ok(await goneWithin(2000, hung))
})

test('a signal during a diff leaves no git or temporary folder behind', { skip: process.platform === 'win32' }, async t => {
  const { child, exited, git, temp, openPage } = await reviewWithHangingGit(t)
  await openPage()
  git.hangOn('add --all')
  const hung = await git.hung()
  const tempDirs = () => Array.fromAsync(glob('marginalia-*', { cwd: temp }))
  assert.equal((await tempDirs()).length, 1)
  child.kill('SIGTERM')
  assert.deepEqual(await exited, [null, 'SIGTERM'])
  assert.deepEqual(await tempDirs(), [])
  assert.ok(await goneWithin(2000, hung))
})
