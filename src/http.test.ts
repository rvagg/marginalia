import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AddressInfo } from 'node:net'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { WebSocket } from 'ws'
import { CommentMailbox } from './comments.js'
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
  const state: WebState = {
    clients: new Set(),
    lastDiff: '',
    diffFrom: '',
    projectDir: '.',
    seq: 0,
    mailbox: new CommentMailbox(),
    threads: new ThreadLog()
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
    const anchor = { line: 3, text: 'x', before: [], after: [] }
    a.ws.send(JSON.stringify({ type: 'comment', file: 'a.js', line: 3, side: 'right', text: 'Why?', anchor }))
    const [seenByA, seenByB] = await Promise.all([a.next('thread'), b.next('thread')])
    assert.deepEqual(seenByA, seenByB)
    assert.equal(seenByA.thread.id, 't_1')
    assert.deepEqual(seenByA.thread.anchor, anchor)
    assert.deepEqual(published, [{ type: 'inline', file: 'a.js', thread_id: 't_1', line: '3', side: 'right', code: 'x' }])

    b.ws.send(JSON.stringify({ type: 'resolve', thread_id: 't_1', resolved: true }))
    assert.equal((await a.next('thread')).thread.resolved, true)
    assert.equal(published.length, 1)

    const reloaded = await connect()
    assert.deepEqual(reloaded.init.threads.map((t: any) => [t.id, t.resolved, t.messages.length]), [['t_1', true, 1]])
  } finally {
    for (const ws of sockets) ws.close()
    await new Promise<void>(resolve => http.close(() => resolve()))
  }
})
