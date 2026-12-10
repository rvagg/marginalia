import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { watchParentDisconnect } from './lifecycle.js'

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
