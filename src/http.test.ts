import assert from 'node:assert/strict'
import { test } from 'node:test'
import { request } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { WebSocket } from 'ws'
import { CommentMailbox } from './comments.js'
import { DrawingBoard } from './drawings.js'
import { createHttpServer, getAgentDisplayName, type WebState } from './http.js'
import { ThreadLog } from './threads.js'

test('agent display name uses the MCP client identity', () => {
  assert.equal(getAgentDisplayName('omp-coding-agent'), 'omp-coding-agent')
  assert.equal(getAgentDisplayName('Claude Code'), 'claude')
  assert.equal(getAgentDisplayName(undefined), 'agent')
  assert.equal(getAgentDisplayName('   '), 'agent')
})

test('agent display name is bounded', () => {
  assert.equal(getAgentDisplayName('x'.repeat(100)), 'x'.repeat(48))
})

test('threads reach every tab, survive a reload and resolve without telling the agent', async () => {
  let activity = 0
  const state: WebState = {
    clients: new Set(),
    lastDiff: '',
    diffFrom: '',
    projectDir: '.',
    mailbox: new CommentMailbox(),
    pickup: { ask: false, unseen: ['t_1'] },
    threads: new ThreadLog(),
    drawings: new DrawingBoard(),
    token: 'secret',
    poll: { everyMs: 500, error: null },
    instance: 'i1',
    title: 'Hardening',
    session: '1019b442-4fc0-4b12-84f7-37ac7fd57da1',
    reviewer: 'octocat',
    noteActivity: () => { activity++ },
    received: new Set()
  }
  const published: Array<Record<string, string>> = []
  const mcp = new Server({ name: 'test', version: '1.0.0' }, { capabilities: {} })
  const http = createHttpServer('.', state, mcp, (_text, meta) => { published.push(meta) }, async () => {})
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  const { port } = http.address() as AddressInfo
  const sockets: WebSocket[] = []

  // next(type) takes the socket's next message of that type, waiting if none has arrived.
  async function connect() {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`)
    sockets.push(ws)
    const queue: Array<Record<string, any>> = []
    const waiters: Array<() => void> = []
    ws.on('message', raw => {
      queue.push(JSON.parse(raw.toString()))
      waiters.splice(0).forEach(wake => wake())
    })
    const next = async (type: string): Promise<Record<string, any>> => {
      for (;;) {
        const i = queue.findIndex(m => m.type === type)
        if (i >= 0) return queue.splice(i, 1)[0]!
        await new Promise<void>(resolve => waiters.push(resolve))
      }
    }
    return { ws, next, init: await next('init') }
  }

  try {
    const a = await connect()
    const b = await connect()
    assert.deepEqual(a.init.poll, { everyMs: 500, error: null })
    const anchor = { line: 3, text: 'x', before: [], after: [] }
    a.ws.send(JSON.stringify({ type: 'comment', file: 'a.js', line: 3, side: 'right', text: 'Why?', anchor }))
    const [seenByA, seenByB] = await Promise.all([a.next('thread'), b.next('thread')])
    assert.deepEqual(seenByA, seenByB)
    assert.equal(seenByA.thread.id, 't_1')
    assert.deepEqual(seenByA.thread.anchor, anchor)
    assert.deepEqual(published, [{ type: 'inline', file: 'a.js', thread_id: 't_1', line: '3', side: 'right', code: 'x' }])

    const start = { side: 'left', anchor: { line: 1, text: 'w', before: [], after: [] } }
    a.ws.send(JSON.stringify({ type: 'comment', file: 'a.js', line: 3, side: 'right', start_line: 1, start_side: 'left', text: 'These?', anchor, start, code: 'w\nx' }))
    const range = await a.next('thread')
    assert.deepEqual([range.thread.start, range.thread.code], [start, 'w\nx'])
    assert.deepEqual(published[1], { type: 'inline', file: 'a.js', thread_id: 't_2', line: '3', side: 'right', start_line: '1', start_side: 'left', code: 'w\nx' })
    await b.next('thread')

    b.ws.send(JSON.stringify({ type: 'resolve', thread_id: 't_1', resolved: true }))
    assert.equal((await a.next('thread')).thread.resolved, true)
    assert.equal(published.length, 2)

    // A malformed anchor can't reach other tabs' markup; the comment goes to the file.
    a.ws.send(JSON.stringify({ type: 'comment', file: 'a.js', line: 3, side: 'right', text: 'Odd', anchor: { line: '<img src=x>', text: 'x', before: [], after: [] } }))
    const odd = await a.next('thread')
    await b.next('thread')
    assert.deepEqual([odd.thread.anchor, odd.thread.side], [undefined, undefined])
    assert.equal(published[2]?.type, 'file')

    const reloaded = await connect()
    assert.deepEqual(reloaded.init.threads.map((t: any) => [t.id, t.resolved, t.messages.length]), [['t_1', true, 1], ['t_2', false, 1], ['t_3', false, 1]])
    assert.equal(reloaded.init.instance, 'i1')
    assert.equal(reloaded.init.title, 'Hardening')
    assert.equal(reloaded.init.session, '1019b442-4fc0-4b12-84f7-37ac7fd57da1')
    assert.equal(reloaded.init.reviewer, 'octocat')
    assert.deepEqual(reloaded.init.pickup, { ask: false, unseen: ['t_1'] })

    const general = JSON.stringify({ type: 'general', text: 'Overall?', client_id: 'c1' })
    a.ws.send(general)
    assert.deepEqual(await a.next('ack'), { type: 'ack', client_id: 'c1' })
    a.ws.send(general)
    assert.deepEqual(await a.next('ack'), { type: 'ack', client_id: 'c1' })
    assert.equal(published.filter(m => m.type === 'general').length, 1)

    a.ws.send(JSON.stringify({ type: 'thread_reply', thread_id: 't_99', text: 'Lost?', client_id: 'c2' }))
    assert.deepEqual(await a.next('ack'), { type: 'ack', client_id: 'c2', error: "this thread isn't in the current review" })
    assert.equal(published.length, 4)

    a.ws.send(JSON.stringify({ type: 'general', text: 'x'.repeat(64 * 1024 + 1), client_id: 'c3' }))
    assert.deepEqual(await a.next('ack'), { type: 'ack', client_id: 'c3', error: 'the comment is over 64 KB' })
    assert.equal(published.length, 4)

    // A heartbeat only shows that a tab is open, which isn't activity.
    const beforePing = activity
    a.ws.send(JSON.stringify({ type: 'ping' }))
    await a.next('pong')
    assert.equal(activity, beforePing)
    const c = await connect()
    assert.equal(activity, beforePing + 1)
    c.ws.send(JSON.stringify({ type: 'general', text: 'Still here', client_id: 'c4' }))
    await c.next('ack')
    assert.equal(activity, beforePing + 2)

    const drawing = state.drawings.show('/tmp/path.html', 'Path', '<p>Hi</p>')
    const d = await connect()
    assert.deepEqual(d.init.drawings, [drawing])
    d.ws.send(JSON.stringify({ type: 'general', text: 'Move this', drawing: drawing.id }))
    assert.deepEqual((await d.next('thread')).thread.drawing, { id: drawing.id, title: 'Path' })
    const onDrawing: Record<string, string> | undefined = published.at(-1)
    assert.equal(onDrawing?.drawing, '/tmp/path.html')
    const called = { line: 7, text: 'call()', before: [], after: [] }
    d.ws.send(JSON.stringify({ type: 'comment', file: 'src/other.ts', line: 7, side: 'right', anchor: called, text: 'Why here?', drawing: drawing.id }))
    const onCode = (await d.next('thread')).thread
    assert.deepEqual([onCode.file, onCode.anchor], ['src/other.ts', called])
    const { thread_id, ...meta }: Record<string, string> = published.at(-1) ?? {}
    assert.equal(thread_id, onCode.id)
    assert.deepEqual(meta, { type: 'inline', file: 'src/other.ts', line: '7', side: 'right', code: 'call()', drawing: '/tmp/path.html' })

    const commit = 'c0ffee'.repeat(7).slice(0, 40)
    d.ws.send(JSON.stringify({ type: 'comment', file: 'a.js', line: 7, side: 'left', anchor: called, text: 'And then?', drawing: drawing.id, commit }))
    assert.equal((await d.next('thread')).thread.commit, commit)
    const onCommit: Record<string, string> = published.at(-1) ?? {}
    assert.deepEqual([onCommit.side, onCommit.base], ['left', commit])
    d.ws.send(JSON.stringify({ type: 'comment', file: 'a.js', line: 7, side: 'right', anchor: called, text: 'Before?', drawing: drawing.id, commit: '--all', kept: true, kept_at: 1700000000000 }))
    const keptThread = (await d.next('thread')).thread
    assert.deepEqual([keptThread.commit, keptThread.keptAt], [undefined, 1700000000000])
    const onKept: Record<string, string> = published.at(-1) ?? {}
    assert.deepEqual([onKept.kept, onKept.base], ['true', undefined])
    d.ws.send(JSON.stringify({ type: 'comment', file: 'a.js', line: 7, side: 'left', anchor: called, text: 'Why drop it?', drawing: drawing.id, base: commit, kept: true, kept_at: 1700000000000 }))
    assert.equal((await d.next('thread')).thread.commit, undefined)
    const onKeptDeletion: Record<string, string> = published.at(-1) ?? {}
    assert.deepEqual([onKeptDeletion.side, onKeptDeletion.kept, onKeptDeletion.base], ['left', 'true', commit])

    const drawn = state.drawings.drawn(drawing.version, 5000)
    d.ws.send(JSON.stringify({ type: 'drawing_report', version: drawing.version, width: 800, problems: Array(50).fill('x'.repeat(1000)) }))
    assert.deepEqual(await drawn, { width: 800, problems: Array(12).fill('x'.repeat(300)) })

    for (const closed of [true, false]) {
      d.ws.send(JSON.stringify({ type: 'close_drawing', id: drawing.id, closed }))
      assert.deepEqual(await b.next('drawing_closed'), { type: 'drawing_closed', id: drawing.id, closed })
      assert.equal(state.drawings.get(drawing.id)?.closed, closed)
    }
  } finally {
    for (const ws of sockets) ws.close()
    await new Promise<void>(resolve => http.close(() => resolve()))
  }
})

test('strangers are refused before the WebSocket opens and the API runs', async () => {
  const state: WebState = {
    clients: new Set(),
    lastDiff: '',
    diffFrom: '',
    projectDir: '.',
    mailbox: new CommentMailbox(),
    pickup: { ask: false, unseen: [] },
    threads: new ThreadLog(),
    drawings: new DrawingBoard(),
    token: 'secret-token-1234',
    poll: { everyMs: 500, error: null },
    instance: 'i1',
    title: '',
    session: null,
    reviewer: null,
    noteActivity: () => {},
    received: new Set()
  }
  const mcp = new Server({ name: 'test', version: '1.0.0' }, { capabilities: {} })
  const http = createHttpServer('.', state, mcp, () => {}, async () => {})
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  const { port } = http.address() as AddressInfo
  const base = `http://127.0.0.1:${port}`

  // Resolves with the handshake status, and the protocol the server chose.
  const handshake = (protocols: string[], headers: Record<string, string>) => new Promise<string>((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, protocols, { headers })
    ws.on('open', () => { resolve(`101 ${ws.protocol}`); ws.close() })
    ws.on('unexpected-response', (_req, res) => resolve(String(res.statusCode)))
    ws.on('error', () => {})
  })

  try {
    assert.equal(await handshake(['marginalia'], { origin: 'https://evil.example' }), '403')
    assert.equal(await handshake(['marginalia'], { origin: base }), '101 marginalia')
    // A LAN hostname needs the token, which the server never echoes back.
    const lan = { host: `192.168.1.5:${port}`, origin: `http://192.168.1.5:${port}` }
    assert.equal(await handshake(['marginalia'], lan), '403')
    assert.equal(await handshake(['marginalia', 'marginalia.wrong-token-12345'], lan), '403')
    assert.equal(await handshake(['marginalia', 'marginalia.secret-token-1234'], lan), '101 marginalia')

    state.mailbox.add({ content: 'keep me', meta: { thread_id: 't_1' } })
    const sameSite = await fetch(`${base}/api/pending-comments`, { headers: { 'sec-fetch-site': 'same-site' } })
    assert.equal(sameSite.status, 403)
    assert.match(state.mailbox.read(), /keep me/)
    const drained = await fetch(`${base}/api/pending-comments`)
    assert.equal(drained.status, 200)
    assert.match(await drained.text(), /keep me/)
    assert.equal(state.mailbox.read(), '')

    assert.equal((await fetch(`${base}/api/access`)).status, 204)
    const lanStatus = (path: string, headers: Record<string, string> = {}) => new Promise<number>((resolve, reject) => {
      request({ port, path, headers: { host: `192.168.1.5:${port}`, ...headers } }, res => { res.resume(); resolve(res.statusCode ?? 0) }).on('error', reject).end()
    })
    assert.equal(await lanStatus('/api/access'), 403)
    assert.equal(await lanStatus('/api/access', { authorization: 'Bearer secret-token-1234' }), 204)

    // Refused before the diff is consulted; unknown to it once allowed.
    assert.equal(await lanStatus('/api/blob/' + 'a'.repeat(40)), 403)
    assert.equal(await lanStatus('/api/blob/' + 'a'.repeat(40), { authorization: 'Bearer secret-token-1234' }), 404)

    assert.equal(await lanStatus('/api/wait'), 403)
    assert.equal(state.mailbox.waiting, false)

    assert.equal(await lanStatus('/api/bases?q=main'), 403)
    assert.equal(await lanStatus('/api/bases?q=main', { authorization: 'Bearer secret-token-1234' }), 200)

    // Libraries come from the installed packages, and only the listed files.
    const vendor = await fetch(`${base}/vendor/marked.umd.js`)
    assert.equal(vendor.status, 200)
    assert.match(await vendor.text(), /marked/)
    assert.match(vendor.headers.get('content-security-policy') ?? '', /img-src 'self' data:/)
    assert.equal((await fetch(`${base}/vendor/package.json`)).status, 404)
    assert.equal((await fetch(`${base}/vendor/..%2Fpackage.json`)).status, 404)
  } finally {
    for (const ws of state.clients) ws.close()
    await new Promise<void>(resolve => http.close(() => resolve()))
  }
})

test('a waiting request is held until a comment arrives, forgotten if it is killed, and names the next', async () => {
  const mailbox = new CommentMailbox()
  const state: WebState = {
    clients: new Set(),
    lastDiff: '',
    diffFrom: '',
    projectDir: '.',
    mailbox,
    pickup: { ask: false, unseen: [] },
    threads: new ThreadLog(),
    drawings: new DrawingBoard(),
    token: 'secret-token-1234',
    poll: { everyMs: 500, error: null },
    instance: 'i1',
    title: '',
    session: null,
    reviewer: null,
    noteActivity: () => { assert.fail('waiting is not activity') },
    received: new Set()
  }
  const mcp = new Server({ name: 'test', version: '1.0.0' }, { capabilities: {} })
  const http = createHttpServer('.', state, mcp, () => {}, async () => {})
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/api/wait`
  const until = async (check: () => boolean) => { while (!check()) await new Promise(resolve => setTimeout(resolve, 5)) }

  try {
    const killed = new AbortController()
    const aborted = assert.rejects(fetch(url, { signal: killed.signal }))
    await until(() => mailbox.waiting)
    killed.abort()
    await aborted
    await until(() => !mailbox.waiting)

    const held = fetch(url).then(res => res.text())
    await until(() => mailbox.waiting)
    mailbox.add({ content: 'look here', meta: { thread_id: 't_1' } })
    const answer = await held
    assert.match(answer, /^<channel [^>]*thread_id="t_1"[^>]*>\nlook here\n<\/channel>\n\n/)
    assert.ok(answer.endsWith(`\n\ncurl -sS ${url}/1\n`), answer)

    const next = fetch(`${url}/1`).then(res => res.text())
    await until(() => mailbox.waiting)
    mailbox.add({ content: 'and here', meta: { thread_id: 't_2' } })
    assert.match(await next, /^<channel [^>]*>\nand here\n[^]*\/api\/wait\/2\n$/)
    assert.equal((await fetch(`${url}/x`)).status, 404)
  } finally {
    await new Promise<void>(resolve => http.close(() => resolve()))
  }
})

test('a drawing is served sealed off from the review page', async () => {
  const state = { drawings: new DrawingBoard(), clients: new Set(), token: 'secret' } as unknown as WebState
  const http = createHttpServer(fileURLToPath(new URL('../ui', import.meta.url)), state, new Server({ name: 'test', version: '1.0.0' }, { capabilities: {} }), () => {}, async () => {})
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  try {
    const { port } = http.address() as AddressInfo
    const policy = async (path: string) => (await fetch(`http://127.0.0.1:${port}${path}`)).headers.get('content-security-policy') ?? ''
    const drawing = await policy('/drawing')
    assert.match(drawing, /^sandbox allow-scripts; default-src 'none';/)
    assert.match(drawing, /script-src 'self';/)
    assert.doesNotMatch(drawing, /connect-src|allow-same-origin/)
    assert.match(await policy('/'), /script-src 'self';/)
  } finally {
    await new Promise<void>(resolve => http.close(() => resolve()))
  }
})

test('a page that goes silent is dropped, but not one that answers late', async t => {
  const state: WebState = { clients: new Set(), lastDiff: '', diffFrom: '', projectDir: '.', mailbox: new CommentMailbox(), pickup: { ask: false, unseen: [] }, threads: new ThreadLog(), drawings: new DrawingBoard(), token: '', poll: { everyMs: 500, error: null }, instance: 'i1', title: '', session: null, reviewer: null, noteActivity: () => {}, received: new Set() }
  const pingMs = 100
  const http = createHttpServer('.', state, new Server({ name: 'test', version: '1.0.0' }, { capabilities: {} }), () => {}, async () => {}, pingMs)
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  const { port } = http.address() as AddressInfo
  const late = new WebSocket(`ws://127.0.0.1:${port}`)
  const silent = new WebSocket(`ws://127.0.0.1:${port}`, { autoPong: false })
  t.after(async () => {
    late.terminate()
    silent.terminate()
    await new Promise<void>(resolve => http.close(() => resolve()))
  })

  await once(late, 'open')
  late.pause()
  setTimeout(() => { late.resume() }, pingMs * 2)
  await once(silent, 'close')
  await delay(pingMs * 5)
  assert.equal(late.readyState, WebSocket.OPEN)
  assert.equal(state.clients.size, 1)
})
