import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { connect, createServer, type AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { glob, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { WebSocket } from 'ws'
import { goneWithin, hangingGit } from './test-util/hanging-git.js'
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
async function spawnServer() {
  const child = spawn(process.execPath, [fileURLToPath(new URL('./server.js', import.meta.url))], { stdio: 'pipe' })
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

// An agent client of a real server process.
async function connectClient(settings: Record<string, string> = {}) {
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('./server.js', import.meta.url))],
    env: { ...process.env, MARGINALIA_PORT: '0', MARGINALIA_HOST: '127.0.0.1', ...settings } as Record<string, string>,
    stderr: 'ignore'
  }))
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }))
    return result.content[0]?.type === 'text' ? result.content[0].text : ''
  }
  return { client, call }
}

test('a review started in a subfolder takes paths from the root of the repository, as its diff does', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-root-'))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  await mkdir(join(dir, 'packages/a'), { recursive: true })
  await writeFile(join(dir, 'packages/a/file.ts'), 'one\n')
  const { client, call } = await connectClient()
  try {
    const report = await call('start', { dir: join(dir, 'packages/a') })
    const { diff, projectDir } = await fetch(`${/http:\S+/.exec(report)![0]}/api/diff`).then(res => res.json()) as { diff: string, projectDir: string }
    assert.equal(await realpath(projectDir), await realpath(dir))
    assert.match(diff, /^\+\+\+ b\/packages\/a\/file\.ts$/m)
    assert.match(await call('show_context', { file: 'packages/a/file.ts' }), /^"file\.ts" is ready/)
    assert.match(await call('show_context', { file: 'file.ts' }), /can't read it \(ENOENT\)/)
  } finally {
    await client.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('an edit reaches the page as one message, with the diff and the code in a tab that it changed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-live-'))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  await writeFile(join(dir, 'a.ts'), 'one\ntwo\n')
  const { client, call } = await connectClient()
  try {
    const url = /http:\S+/.exec(await call('start', { dir }))![0]
    await call('show_context', { file: 'a.ts', startLine: 2, endLine: 2 })
    const ws = new WebSocket(url.replace(/^http/, 'ws'), ['marginalia'])
    const messages: Array<Record<string, any>> = []
    const changed = new Promise<Record<string, any>>(resolve => {
      ws.on('message', raw => {
        const msg = JSON.parse(raw.toString())
        messages.push(msg)
        if (msg.type === 'init') void writeFile(join(dir, 'a.ts'), 'zero\none\ntwo\n')
        if (msg.type === 'diff') resolve(msg)
      })
    })
    const { diff, code } = await changed
    const [drawing] = messages[0]!.drawings
    assert.match(diff, /^\+zero$/m)
    assert.equal(code[drawing.id].version, drawing.version)
    assert.deepEqual(Object.values<any>(code[drawing.id].code.excerpts).map(({ range }) => range), [[3, 3]])
    ws.close()
  } finally {
    await client.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('a review started against a commit message search keeps the commit it finds', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-search-'))
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, encoding: 'utf8' }).trim()
  git('init', '-q')
  git('commit', '-q', '--allow-empty', '-m', 'fix the parser')
  const { client, call } = await connectClient()
  try {
    const report = await call('start', { dir, base: ':/fix' })
    const { base } = await fetch(`${/http:\S+/.exec(report)![0]}/api/diff`).then(res => res.json()) as { base: string }
    assert.equal(base, git('rev-parse', '--short', 'HEAD'))
    assert.match(await call('start', { dir, base: ':/nothing' }), /base ":\/nothing" is not a commit/)
  } finally {
    await client.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('an idle review stops, says why, and starts again', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-idle-'))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  const { client, call } = await connectClient({ MARGINALIA_IDLE_STOP: '1s' })
  // Collects a page's messages until its socket closes.
  const openPage = async (startReport: string) => {
    const [, url] = /^marginalia started at (\S+)/.exec(startReport)!
    const ws = new WebSocket(url!.replace(/^http/, 'ws'), ['marginalia'])
    const messages: Array<Record<string, any>> = []
    ws.on('message', raw => { messages.push(JSON.parse(raw.toString())) })
    const closed = once(ws, 'close')
    await once(ws, 'open')
    if (!messages.length) await once(ws, 'message')
    return { ws, messages, closed, init: messages[0]! }
  }

  try {
    const report = await call('start', { dir, title: 'Idle' })
    const first = await openPage(report)
    const waiting = fetch(`${/http:\S+/.exec(report)![0]}/api/wait`).then(res => res.text())
    await first.closed
    assert.match(await waiting, /^The review of .+ has stopped after 1 second without activity\. Don't run this command again\./)
    assert.deepEqual(first.messages.at(-1), { type: 'stopped', why: 'after 1 second without activity' })
    assert.match(await call('get_url'), /^marginalia is not running: the review of .+ stopped just now after 1 second without activity\./)
    assert.match(await call('poll_comments'), /stopped just now after 1 second without activity/)

    const second = await openPage(await call('start', { dir }))
    assert.equal(second.init.type, 'init')
    assert.equal(second.init.title, 'Idle')
    assert.notEqual(second.init.instance, first.init.instance)
    second.ws.close()
  } finally {
    await client.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

// A review in a process of its own, with a git that can hang and a temporary folder to check.
async function reviewWithHangingGit(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-hang-'))
  const [repo, temp] = [join(dir, 'repo'), join(dir, 'temp')]
  await Promise.all([mkdir(repo), mkdir(temp)])
  execFileSync('git', ['init', '-q'], { cwd: repo })
  await writeFile(join(repo, 'a.txt'), 'one\n')
  const git = hangingGit(dir)
  const child = spawn(process.execPath, [fileURLToPath(new URL('./server.js', import.meta.url))], {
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
    if (log.includes('watching')) break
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
