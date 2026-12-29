import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { findReviewer } from './reviewer.js'

const hasGh = (() => { try { execFileSync('gh', ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()

test('findReviewer prefers a GitHub username to a git name', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-reviewer-'))
  const gitConfig = join(dir, 'gitconfig')
  const ghConfig = join(dir, 'gh')
  // Outside any repository, with none of this machine's own settings.
  const machine = { timeout: 20_000, env: { ...process.env, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: tmpdir(), GH_CONFIG_DIR: ghConfig } }
  try {
    await mkdir(ghConfig)
    await writeFile(gitConfig, '')
    assert.equal(await findReviewer(dir, machine), null)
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
