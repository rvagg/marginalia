import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { test } from 'node:test'
import { fromHome } from './session.js'

test('Claude Code is found through a shell between it and marginalia', { skip: process.platform === 'win32' }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-session-of-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const find = join(dir, 'find.mjs')
  await writeFile(find, `import { describeSession } from ${JSON.stringify(new URL('./session.js', import.meta.url).href)}
console.log(await describeSession().claude.command())
`)
  // Stands in for Claude Code. The trailing exit keeps the shell from replacing itself with node.
  const claude = join(dir, 'claude.mjs')
  await writeFile(claude, `import { execFileSync } from 'node:child_process'
execFileSync('sh', ['-c', '"$0" "$1"; exit $?', process.execPath, ${JSON.stringify(find)}], { stdio: 'inherit' })
`)
  const args = [claude, '--dangerously-load-development-channels', 'server:marginalia']
  const child = spawn(process.execPath, args, { argv0: 'claude', stdio: ['ignore', 'pipe', 'inherit'] })
  assert.equal((await text(child.stdout)).trim(), ['claude', ...args].join(' '))
})

test("a folder in the user's home is written from there", () => {
  const home = join(tmpdir(), 'ada')
  for (const [path, written] of [['', '~'], ['git/app', join('~', 'git/app')], ['..dots', join('~', '..dots')], ['../adam', join(tmpdir(), 'adam')]]) {
    assert.equal(fromHome(join(home, path!), home), written)
  }
})
