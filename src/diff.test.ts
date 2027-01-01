import assert from 'node:assert/strict'
import { execFile as execFileCb } from 'node:child_process'
import { mkdir, mkdtemp, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { test } from 'node:test'
import { cleanUp, CommandTimeout } from './commands.js'
import { currentBranch, getCurrentDiff, readNewVersion } from './diff.js'
import { useHangingGit } from './test-util/hanging-git.js'

const execFile = promisify(execFileCb)

async function withRepo(fn: (dir: string) => Promise<void>, options: string[] = []): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-test-'))
  try {
    await execFile('git', ['init', ...options], { cwd: dir })
    await execFile('git', ['config', 'user.email', 'test@example.com'], { cwd: dir })
    await execFile('git', ['config', 'user.name', 'Marginalia Test'], { cwd: dir })
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}

test('getCurrentDiff includes tracked and untracked changes without touching real index', async () => {
  await withRepo(async (dir) => {
    await writeFile(join(dir, 'tracked.txt'), 'one\n')
    await execFile('git', ['add', 'tracked.txt'], { cwd: dir })
    await execFile('git', ['commit', '-m', 'initial'], { cwd: dir })

    await writeFile(join(dir, 'tracked.txt'), 'one\ntwo\n')
    await writeFile(join(dir, 'untracked.txt'), 'new\n')

    const { diff } = await getCurrentDiff(dir)
    const { stdout: staged } = await execFile('git', ['diff', '--cached', '--name-only'], { cwd: dir })

    assert.match(diff, /diff --git a\/tracked\.txt b\/tracked\.txt/)
    assert.match(diff, /diff --git a\/untracked\.txt b\/untracked\.txt/)
    assert.equal(staged, '')
  })
})

test('getCurrentDiff works in a repo with no commits', async () => {
  await withRepo(async (dir) => {
    await mkdir(join(dir, 'src'))
    await writeFile(join(dir, 'src', 'new.txt'), 'new\n')

    const { diff } = await getCurrentDiff(dir)

    assert.match(diff, /diff --git a\/src\/new\.txt b\/src\/new\.txt/)
    assert.match(diff, /new file mode/)
  })
})

test('getCurrentDiff works before the first commit whichever hash a repository uses', async () => {
  for (const format of ['sha1', 'sha256']) {
    await withRepo(async dir => {
      await writeFile(join(dir, 'new.txt'), 'new\n')
      assert.match((await getCurrentDiff(dir)).diff, /^\+new$/m)
    }, [`--object-format=${format}`])
  }
})

test('currentBranch names a branch before its first commit, and nothing on a detached HEAD', async () => {
  await withRepo(async dir => {
    await execFile('git', ['switch', '-c', 'feature/one'], { cwd: dir })
    assert.equal(await currentBranch(dir), 'feature/one')
    await execFile('git', ['commit', '--allow-empty', '-m', 'initial'], { cwd: dir })
    await execFile('git', ['switch', '--detach'], { cwd: dir })
    assert.equal(await currentBranch(dir), null)
  })
})

test('getCurrentDiff rejects outside a git repository', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-not-repo-'))
  try {
    await assert.rejects(() => getCurrentDiff(dir))
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('getCurrentDiff sees an edit made in the same second as a commit', async () => {
  await withRepo(async (dir) => {
    const file = join(dir, 'a.txt')
    const second = new Date('2026-01-01T00:00:00Z')
    // Leaves size and mtime, set below, as all that git compares.
    await execFile('git', ['config', 'core.trustctime', 'false'], { cwd: dir })
    await writeFile(file, 'old\n')
    await utimes(file, second, second)
    await execFile('git', ['add', '.'], { cwd: dir })
    await execFile('git', ['commit', '-m', 'initial'], { cwd: dir })
    await utimes(join(dir, '.git', 'index'), second, second)
    await writeFile(file, 'new\n')
    await utimes(file, second, second)

    assert.match((await getCurrentDiff(dir)).diff, /^\+new$/m)
  })
})

test('getCurrentDiff keeps tracked files that match ignore rules', async () => {
  await withRepo(async (dir) => {
    await writeFile(join(dir, 'kept.txt'), 'one\n')
    await writeFile(join(dir, '.gitignore'), 'kept.txt\n')
    await execFile('git', ['add', '--force', 'kept.txt', '.gitignore'], { cwd: dir })
    await execFile('git', ['commit', '-m', 'initial'], { cwd: dir })

    assert.equal((await getCurrentDiff(dir)).diff, '')

    await writeFile(join(dir, 'kept.txt'), 'one\ntwo\n')
    assert.match((await getCurrentDiff(dir)).diff, /^\+two$/m)
  })
})

test('getCurrentDiff keeps an uninitialised submodule in a linked worktree', async () => {
  await withRepo(async (sub) => {
    await writeFile(join(sub, 'sub.txt'), 'sub\n')
    await execFile('git', ['add', 'sub.txt'], { cwd: sub })
    await execFile('git', ['commit', '-m', 'sub'], { cwd: sub })

    await withRepo(async (dir) => {
      await execFile('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', sub, 'sub'], { cwd: dir })
      await execFile('git', ['commit', '-m', 'add submodule'], { cwd: dir })
      const worktree = join(dir, 'wt')
      await execFile('git', ['worktree', 'add', worktree], { cwd: dir })

      assert.equal((await getCurrentDiff(worktree)).diff, '')
    })
  })
})

async function commit(dir: string, file: string, content: string): Promise<void> {
  await writeFile(join(dir, file), content)
  await execFile('git', ['add', file], { cwd: dir })
  await execFile('git', ['commit', '-m', file], { cwd: dir })
}

test('getCurrentDiff against a base diffs from its merge-base with HEAD', async () => {
  await withRepo(async (dir) => {
    await commit(dir, 'shared.txt', 'shared\n')
    const { stdout: shared } = await execFile('git', ['rev-parse', 'HEAD'], { cwd: dir })
    await execFile('git', ['branch', 'staging'], { cwd: dir })
    await commit(dir, 'feature.txt', 'feature\n')
    await execFile('git', ['checkout', 'staging'], { cwd: dir })
    await commit(dir, 'upstream.txt', 'upstream\n')
    await execFile('git', ['checkout', '-'], { cwd: dir })
    await writeFile(join(dir, 'local.txt'), 'local\n')

    const { diff, from } = await getCurrentDiff(dir, 'staging')

    assert.equal(from, shared.trim())
    assert.match(diff, /diff --git a\/feature\.txt b\/feature\.txt/)
    assert.match(diff, /diff --git a\/local\.txt b\/local\.txt/)
    assert.doesNotMatch(diff, /upstream\.txt/)
    assert.doesNotMatch(diff, /shared\.txt/)
  })
})

test('getCurrentDiff against an earlier commit on the branch starts there', async () => {
  await withRepo(async (dir) => {
    await commit(dir, 'first.txt', 'first\n')
    const { stdout } = await execFile('git', ['rev-parse', 'HEAD'], { cwd: dir })
    await commit(dir, 'second.txt', 'second\n')

    const { diff, from } = await getCurrentDiff(dir, stdout.trim())

    assert.equal(from, stdout.trim())
    assert.match(diff, /diff --git a\/second\.txt b\/second\.txt/)
    assert.doesNotMatch(diff, /first\.txt/)
  })
})

test('getCurrentDiff rejects a base that is not a commit', async () => {
  await withRepo(async (dir) => {
    await commit(dir, 'file.txt', 'file\n')

    await assert.rejects(() => getCurrentDiff(dir, 'no-such-branch'), /base "no-such-branch" is not a commit/)
    await assert.rejects(() => getCurrentDiff(dir, '--output=x'), /is not a commit/)
  })
})

test('getCurrentDiff rejects a diff over 10 MB with a clear error', async () => {
  await withRepo(async (dir) => {
    await writeFile(join(dir, 'huge.txt'), 'x'.repeat(100).concat('\n').repeat(110_000))
    await assert.rejects(getCurrentDiff(dir), /the diff is larger than 10 MB; review against a closer base/)
  })
})

test('readNewVersion gives the content a diff was made from, and only that', async () => {
  await withRepo(async (dir) => {
    await writeFile(join(dir, 'a.txt'), 'old\n')
    await execFile('git', ['add', '.'], { cwd: dir })
    await execFile('git', ['commit', '-m', 'initial'], { cwd: dir })
    await writeFile(join(dir, 'a.txt'), 'new\n')
    await writeFile(join(dir, 'untracked.txt'), 'untracked\n')

    const { diff } = await getCurrentDiff(dir)
    const ids = [...diff.matchAll(/^index ([0-9a-f]+)\.\.([0-9a-f]+)/gm)]
    assert.equal(ids.length, 2)
    // An edit after the diff doesn't change what the diff's own ID names.
    await writeFile(join(dir, 'a.txt'), 'newer\n')
    assert.equal(await readNewVersion(dir, diff, ids[0]![2]!), 'new\n')
    assert.equal(await readNewVersion(dir, diff, ids[1]![2]!), 'untracked\n')

    await assert.rejects(readNewVersion(dir, diff, ids[0]![1]!), /no new version/)
    await assert.rejects(readNewVersion(dir, diff, ids[0]![2]!.slice(0, 7)), /no new version/)
    await assert.rejects(readNewVersion(dir, diff, 'HEAD:a.txt'), /no new version/)

    // JavaScript sees more line breaks than git, so content could pass for an index line.
    const old = ids[0]![1]!
    await writeFile(join(dir, 'fake.txt'), ['\r', '\u2028', '\u2029'].map(eol => `x${eol}index 0000000..${old} 100644\n`).join(''))
    const faked = await getCurrentDiff(dir)
    assert.ok(faked.diff.includes(`index 0000000..${old} `))
    await assert.rejects(readNewVersion(dir, faked.diff, old), /no new version/)
  })
})

test('getCurrentDiff shows renames and prefixed paths whatever git is configured to', async () => {
  await withRepo(async (dir) => {
    await writeFile(join(dir, 'old.txt'), 'some content\n'.repeat(5))
    await execFile('git', ['add', '.'], { cwd: dir })
    await execFile('git', ['commit', '-m', 'initial'], { cwd: dir })
    await rename(join(dir, 'old.txt'), join(dir, 'new.txt'))

    for (const [key, value] of [['diff.renames', 'false'], ['diff.noprefix', 'true'], ['diff.mnemonicPrefix', 'true']] as const) {
      await execFile('git', ['config', key, value], { cwd: dir })
      const { diff } = await getCurrentDiff(dir)
      assert.match(diff, /^diff --git a\/old\.txt b\/new\.txt$/m, key)
      assert.match(diff, /^rename from old\.txt$/m, key)
      await execFile('git', ['config', '--unset', key], { cwd: dir })
    }
  })
})

test('getCurrentDiff shows three lines of context whatever git is configured to', async () => {
  await withRepo(async (dir) => {
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`)
    await writeFile(join(dir, 'a.txt'), lines.join('\n'))
    await execFile('git', ['add', '.'], { cwd: dir })
    await execFile('git', ['commit', '-m', 'initial'], { cwd: dir })
    await execFile('git', ['config', 'diff.context', '10'], { cwd: dir })
    await execFile('git', ['config', 'diff.interHunkContext', '10'], { cwd: dir })
    await writeFile(join(dir, 'a.txt'), lines.with(10, 'x').with(20, 'y').join('\n'))

    const { diff } = await getCurrentDiff(dir)
    assert.deepEqual(diff.match(/^@@ \S+ \S+ @@/gm), ['@@ -8,7 +8,7 @@', '@@ -18,7 +18,7 @@'])
  })
})

test('a diff comes with a tree of every file, which is written again only once something changes', async () => {
  await withRepo(async (dir) => {
    const git = async (...args: string[]) => (await execFile('git', args, { cwd: dir })).stdout
    await writeFile(join(dir, 'kept.txt'), 'one\n')
    await writeFile(join(dir, 'moved.txt'), 'two\n')
    await git('add', '.')
    await git('commit', '-m', 'initial')
    await rename(join(dir, 'moved.txt'), join(dir, 'new.txt'))

    const first = await getCurrentDiff(dir)
    assert.equal(await git('ls-tree', '-r', '--name-only', first.tree!), 'kept.txt\nnew.txt\n')
    assert.equal(await git('diff', '--cached', '--name-only'), '')

    await git('prune', '--expire=now')
    assert.deepEqual(await getCurrentDiff(dir, undefined, first), first)
    await assert.rejects(git('cat-file', '-e', first.tree!))
    await writeFile(join(dir, 'new.txt'), 'three\n')
    const { tree } = await getCurrentDiff(dir, undefined, first)
    assert.equal(await git('show', `${tree}:new.txt`), 'three\n')
  })
})

test('a filter that never ends fails the diff, and the next one works', { skip: process.platform === 'win32' }, async t => {
  t.after(cleanUp)
  await withRepo(async (dir) => {
    await writeFile(join(dir, '.gitattributes'), '*.txt filter=slow\n')
    await writeFile(join(dir, 'a.txt'), 'one\n')
    await execFile('git', ['config', 'filter.slow.clean', 'sleep 300'], { cwd: dir })
    await assert.rejects(getCurrentDiff(dir, undefined, undefined, 1000), CommandTimeout)
    await execFile('git', ['config', 'filter.slow.clean', 'cat'], { cwd: dir })
    assert.match((await getCurrentDiff(dir)).diff, /^\+one$/m)
  })
})

test('a git too slow to name the base is not taken for a repository without one', { skip: process.platform === 'win32' }, async t => {
  await withRepo(async (dir) => {
    const git = useHangingGit(t, await mkdtemp(join(dir, 'git-')))
    git.hangOn('rev-parse HEAD')
    await assert.rejects(getCurrentDiff(dir, undefined, undefined, 300), CommandTimeout)
    git.hangOn('rev-parse --verify')
    await assert.rejects(getCurrentDiff(dir, 'main', undefined, 300), CommandTimeout)
  })
})
