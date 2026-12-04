import assert from 'node:assert/strict'
import { execFile as execFileCb } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { test } from 'node:test'
import { listBaseSuggestions } from './refs.js'

const execFile = promisify(execFileCb)

async function withRepo(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-test-'))
  try {
    await execFile('git', ['init', '--initial-branch=main'], { cwd: dir })
    await execFile('git', ['config', 'user.email', 'test@example.com'], { cwd: dir })
    await execFile('git', ['config', 'user.name', 'Marginalia Test'], { cwd: dir })
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function commit(dir: string, file: string): Promise<string> {
  await writeFile(join(dir, file), `${file}\n`)
  await execFile('git', ['add', file], { cwd: dir })
  await execFile('git', ['commit', '-m', `add ${file}`], { cwd: dir })
  const { stdout } = await execFile('git', ['rev-parse', '--short', 'HEAD'], { cwd: dir })
  return stdout.trim()
}

test('listBaseSuggestions lists branches then recent commits', async () => {
  await withRepo(async (dir) => {
    const first = await commit(dir, 'a.txt')
    await execFile('git', ['branch', 'staging'], { cwd: dir })
    await execFile('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], { cwd: dir })
    await execFile('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: dir })
    const second = await commit(dir, 'b.txt')

    const suggestions = await listBaseSuggestions(dir)
    const branches = suggestions.filter(s => !s.label).map(s => s.ref)

    assert.equal(branches[0], 'main')
    assert.deepEqual([...branches].sort(), ['main', 'origin/main', 'staging'])
    assert.deepEqual(suggestions.filter(s => s.label), [
      { ref: second, label: 'add b.txt' },
      { ref: first, label: 'add a.txt' }
    ])
  })
})

test('listBaseSuggestions is empty before the first commit', async () => {
  await withRepo(async (dir) => {
    assert.deepEqual(await listBaseSuggestions(dir), [])
  })
})
