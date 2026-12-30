import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { cleanUp, CommandTimeout, run } from './commands.js'
import { goneWithin } from './test-util/hanging-git.js'

test('a command returns what it printed, or fails with its exit code and errors', async () => {
  assert.deepEqual(await run(process.execPath, ['-e', 'console.log("caf\u00e9")']), { stdout: 'caf\u00e9\n' })
  await assert.rejects(run(process.execPath, ['-e', 'console.log("out"); console.error("why"); process.exitCode = 3']),
    (err: Error & { code?: unknown, stdout?: string }) => err.code === 3 && err.stdout === 'out\n' && /^Command failed: .+\nwhy\n$/s.test(err.message))
  await assert.rejects(run(process.execPath, ['-e', 'console.log("x".repeat(5000))'], { maxBuffer: 1000 }), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })
  await assert.rejects(run('marginalia-no-such-command', []), { code: 'ENOENT' })
})

test('a command gets no input, so one that asks for some ends', async () => {
  assert.deepEqual(await run(process.execPath, ['-e', 'process.stdin.on("end", () => console.log("ended")).resume()']), { stdout: 'ended\n' })
})

test('a command that takes too long is killed along with what it started', { skip: process.platform === 'win32' }, async t => {
  t.after(cleanUp)
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-test-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))
  const pids = join(dir, 'pids')
  // The one it starts holds the output open, which would keep a wait for the end going.
  await assert.rejects(run('sh', ['-c', `sleep 300 & echo $$ $! > '${pids}'; wait`], { timeout: 1000 }),
    (err: Error) => err instanceof CommandTimeout && err.message.startsWith('Stopped after 1s: sh -c '))
  const [parent, child] = (await readFile(pids, 'utf-8')).trim().split(' ').map(Number)
  assert.ok(await goneWithin(2000, [parent!, child!]))
})
