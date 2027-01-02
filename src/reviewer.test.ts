import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { findReviewer } from './reviewer.js'
import { useHangingGit } from './test-util/hanging-git.js'

const hasGh = (() => { try { execFileSync('gh', ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()

test('findReviewer prefers a GitHub username to a git name', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-reviewer-'))
  const gitConfig = join(dir, 'gitconfig')
  const ghConfig = join(dir, 'gh')
  // Outside any repository, with none of this machine's own settings.
  const machine = { timeout: 20_000, env: { ...process.env, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: tmpdir(), GH_CONFIG_DIR: ghConfig } }
  try {
    await mkdir(ghConfig)
    const log = t.mock.method(process.stderr, 'write', () => true)
    await writeFile(gitConfig, '')
    assert.equal(await findReviewer(dir, machine), null)
    assert.equal(log.mock.callCount(), 0)
    // git then exits just as it does when the name isn't set.
    assert.equal(await findReviewer(dir, { ...machine, env: { ...machine.env, GIT_CONFIG_GLOBAL: ghConfig } }), null)
    assert.match(String(log.mock.calls[0]?.arguments[0]), /^marginalia: couldn't look up the reviewer's name: Command failed: git config .+\nwarning: /)
    log.mock.restore()
    await writeFile(gitConfig, '[user]\n\tname = Mona Lisa\n')
    assert.equal(await findReviewer(dir, machine), 'Mona Lisa')
    await writeFile(gitConfig, '[user]\n\tname = Mona Lisa\n[github]\n\tuser = mona\n')
    assert.equal(await findReviewer(dir, machine), 'mona')
    await t.test('from gh, when it is installed', { skip: !hasGh }, async () => {
      await writeFile(join(ghConfig, 'hosts.yml'), 'github.com:\n    user: octocat\n    git_protocol: https\n')
      assert.equal(await findReviewer(dir, machine), 'octocat')
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a name that takes too long to look up is done without, and the log says why', { skip: process.platform === 'win32' }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-reviewer-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const gitConfig = join(dir, 'gitconfig')
  await writeFile(gitConfig, '[user]\n\tname = Mona Lisa\n')
  useHangingGit(t, dir).hangOn('user.name')
  const log = t.mock.method(process.stderr, 'write', () => true)
  const env = { GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: tmpdir(), GH_CONFIG_DIR: dir }
  assert.equal(await findReviewer(dir, { timeout: 500, env }), null)
  const logged = log.mock.calls.map(({ arguments: [text] }) => text)
  assert.ok(logged.includes("marginalia: couldn't look up the reviewer's name: Stopped after 0.5s: git config user.name\n"), logged.join(''))
})
