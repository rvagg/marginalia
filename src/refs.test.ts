import assert from 'node:assert/strict'
import { execFile as execFileCb } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { test } from 'node:test'
import { CommandTimeout } from './commands.js'
import { findCommit, searchBases, settleBase, type BaseMatches } from './refs.js'
import { useHangingGit } from './test-util/hanging-git.js'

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

const git = async (dir: string, ...args: string[]) => (await execFile('git', args, { cwd: dir })).stdout.trim()

// Each commit is a day after the last, so the newest is never in doubt.
let day = 1
async function commit(dir: string, subject: string): Promise<string> {
  const date = `2026-01-${String(day++).padStart(2, '0')}T00:00:00Z`
  await execFile('git', ['commit', '--allow-empty', '-m', subject],
    { cwd: dir, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } })
  return git(dir, 'rev-parse', '--short', 'HEAD')
}

const refs = ({ matches }: BaseMatches) => matches.map(({ ref }) => ref)

test('searchBases lists branches, tags and commits apart, newest first', async () => {
  await withRepo(async (dir) => {
    const first = await commit(dir, 'add a')
    await git(dir, 'branch', 'staging')
    await git(dir, 'tag', 'v1')
    const second = await commit(dir, 'add b')
    await git(dir, 'tag', 'a-later-tag')
    await git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    await git(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    const third = await commit(dir, 'add c')

    const found = await searchBases(dir, '')
    assert.equal(found.exact, null)
    assert.deepEqual(refs(found.branches), ['main', 'origin/main', 'staging'])
    assert.deepEqual(refs(found.tags), ['a-later-tag', 'v1'])
    assert.deepEqual(found.commits, {
      matches: [{ ref: third, label: 'add c' }, { ref: second, label: 'add b' }, { ref: first, label: 'add a' }],
      more: false
    })
  })
})

test('searchBases matches any part of a name, subject or hash start, in any case', async () => {
  await withRepo(async (dir) => {
    const first = await commit(dir, 'Fix the Parser')
    await commit(dir, 'add b')
    for (const name of ['feat/Parser-speed', 'docs', 'heads-up']) await git(dir, 'branch', name)

    const parser = await searchBases(dir, 'parser')
    assert.deepEqual(refs(parser.branches), ['feat/Parser-speed'])
    assert.deepEqual(refs(parser.commits), [first])
    assert.deepEqual(refs((await searchBases(dir, 'feat/p')).branches), ['feat/Parser-speed'])
    assert.deepEqual(refs((await searchBases(dir, first.toUpperCase())).commits), [first])
    // Part of a name, not of the namespace git keeps it in.
    assert.deepEqual(refs((await searchBases(dir, 'heads')).branches), ['heads-up'])
    const none = await searchBases(dir, 'zzz')
    assert.deepEqual([none.exact, none.branches.matches, none.tags.matches, none.commits.matches], [null, [], [], []])
  })
})

test('searchBases resolves whatever git can read as a commit', async () => {
  await withRepo(async (dir) => {
    const first = await commit(dir, 'add a')
    await commit(dir, 'add b')
    await git(dir, 'branch', 'side', first)

    assert.deepEqual((await searchBases(dir, 'HEAD~1')).exact, { ref: 'HEAD~1', label: 'add a' })
    assert.deepEqual((await searchBases(dir, 'side')).exact, { ref: 'side', label: 'add a' })
    assert.deepEqual((await searchBases(dir, first)).exact, { ref: first, label: 'add a' })
    for (const query of ['sid', 'HEAD~9', 'main..side', '--all', 'a\0b']) {
      assert.equal((await searchBases(dir, query)).exact, null, query)
    }

    // Six hash digits that are also part of a branch's name mean the branch; seven are a hash.
    const hash = await git(dir, 'rev-parse', 'HEAD')
    await git(dir, 'branch', `x-${hash.slice(0, 8)}`)
    assert.equal((await searchBases(dir, hash.slice(0, 6))).exact, null)
    assert.equal((await searchBases(dir, hash.slice(0, 7))).exact?.label, 'add b')
  })
})

test('a search of commit messages gives the commit it finds, not the search', async () => {
  await withRepo(async (dir) => {
    const first = await commit(dir, 'fix the parser')
    await writeFile(join(dir, 'a.txt'), 'a')
    await git(dir, 'add', 'a.txt')
    await commit(dir, 'add a')

    for (const query of [':/the parser', 'HEAD^{/^fix}']) {
      assert.deepEqual((await searchBases(dir, query)).exact, { ref: first, label: 'fix the parser' }, query)
      assert.equal(await settleBase(dir, query), first)
    }
    for (const query of [':/', ':/nothing', 'HEAD:a.txt', 'HEAD^{tree}', '^main']) {
      assert.equal((await searchBases(dir, query)).exact, null, query)
    }
    for (const base of [':/nothing', 'main', 'HEAD~1']) assert.equal(await settleBase(dir, base), base)
  })
})

test('searchBases finds a branch or tag by its whole name, even one that could be a hash', async () => {
  await withRepo(async (dir) => {
    await commit(dir, 'add a')
    await git(dir, 'branch', '1234')
    await git(dir, 'tag', 'beef')
    await commit(dir, 'add b')
    for (const name of ['1234-fix', 'beef-fix']) await git(dir, 'branch', name)

    assert.deepEqual((await searchBases(dir, '1234')).exact, { ref: '1234', label: 'add a' })
    assert.deepEqual((await searchBases(dir, 'beef')).exact, { ref: 'beef', label: 'add a' })

    // The start of a hash isn't a name because a folder of branches has it.
    const start = (await git(dir, 'rev-parse', 'HEAD')).slice(0, 6)
    await git(dir, 'branch', `${start}/fix`)
    assert.equal((await searchBases(dir, start)).exact, null)
  })
})

test('searchBases names a branch so that git does not take a tag for it', async () => {
  await withRepo(async (dir) => {
    await commit(dir, 'add a')
    await git(dir, 'tag', 'v1')
    const second = await commit(dir, 'add b')
    await git(dir, 'branch', 'v1')

    const { matches: [branch] } = (await searchBases(dir, 'v1')).branches
    assert.equal(await git(dir, 'rev-parse', '--short', branch!.ref), second)
  })
})

test('searchBases caps each list, and still finds what it leaves out', async () => {
  await withRepo(async (dir) => {
    await commit(dir, 'add a')
    await git(dir, 'branch', 'oldest')
    await commit(dir, 'add b')
    const head = await git(dir, 'rev-parse', 'HEAD')
    const creating = execFile('git', ['update-ref', '--stdin'], { cwd: dir })
    creating.child.stdin!.end(Array.from({ length: 60 }, (_, i) => `create refs/heads/topic-${i} ${head}\n`).join(''))
    await creating

    const all = (await searchBases(dir, '')).branches
    assert.equal(all.matches.length, 50)
    assert.equal(all.more, true)
    assert.ok(!refs(all).includes('oldest'))
    assert.deepEqual((await searchBases(dir, 'old')).branches, { matches: [{ ref: 'oldest' }], more: false })
  })
})

test('searchBases finds nothing before the first commit', async () => {
  await withRepo(async (dir) => {
    const none = { matches: [], more: false }
    assert.deepEqual(await searchBases(dir, ''), { exact: null, branches: none, tags: none, commits: none })
  })
})

test('a git too slow to look up a commit is not taken for one that finds none', { skip: process.platform === 'win32' }, async t => {
  await withRepo(async (dir) => {
    await commit(dir, 'add a')
    const git = useHangingGit(t, await mkdtemp(join(dir, 'git-')))

    git.hangOn('rev-parse')
    await assert.rejects(findCommit(dir, 'main', 300), CommandTimeout)
    await assert.rejects(settleBase(dir, ':/add', 300), CommandTimeout)
    const { exact, branches, commits } = await searchBases(dir, 'main')
    assert.deepEqual([exact, refs(branches), commits.matches], [null, ['main'], []])

    git.hangOn('log')
    await assert.rejects(searchBases(dir, 'main', 300), CommandTimeout)
  })
})
