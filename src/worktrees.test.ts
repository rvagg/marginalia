import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { folderNames } from '../ui/worktrees.js'
import type { LiveDiff } from './live-diff.js'
import { countChanges, findWorktrees, sharedGitDir, watchWorktrees, type Worktree } from './worktrees.js'

test('folders are named by as much of their paths as tells them apart', () => {
  const names = (...dirs: string[]) => [...folderNames(dirs).values()]
  assert.deepEqual(names('/git/shop'), ['shop'])
  assert.deepEqual(names('/git/shop', '/git/shop-search', '/git/shop/.trees/fix'), ['shop', 'shop-search', 'fix'])
  assert.deepEqual(names('/git/shop', '/work/shop', '/git/other'), ['git/shop', 'work/shop', 'other'])
  assert.deepEqual(names('C:\\git\\shop', 'D:\\git\\shop'), ['C:/git/shop', 'D:/git/shop'])
  assert.deepEqual(names('/shop', '/git/shop', '/'), ['shop', 'git/shop', '/'])
})

/** A folder with a repository in it, `main`, which has one commit. */
async function makeRepository(t: TestContext) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'marginalia-worktrees-')))
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }))
  const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', join(home, dir), ...args], { encoding: 'utf-8' })
  execFileSync('git', ['init', '-q', '-b', 'main', join(home, 'main')])
  await writeFile(join(home, 'main', 'a.ts'), 'a\n')
  git('main', 'add', '.')
  git('main', '-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', 'commit', '-q', '-m', 'add a')
  /** Each worktree's branch, by its folder. */
  const branches = async (found: Worktree[]) =>
    Object.fromEntries(await Promise.all(found.map(async ({ dir, branch }) => [(await realpath(dir)).slice(home.length + 1), branch])))
  return { home, git, branches }
}

test('worktrees are found from any one of them, and only those with files', async t => {
  const { home, git, branches } = await makeRepository(t)
  const find = async (dir: string) => {
    const gitDir = await sharedGitDir(join(home, dir))
    return gitDir === null ? null : branches(await findWorktrees(gitDir))
  }
  git('main', 'worktree', 'add', '-q', '-b', 'fix/one', '../one')
  git('main', 'worktree', 'add', '-q', '--detach', '../two')
  const all = { main: 'main', one: 'fix/one', two: null }
  assert.deepEqual(await find('main'), all)
  assert.deepEqual(await find('two'), all)

  git('.', 'clone', '-q', '--bare', 'main', 'bare.git')
  git('bare.git', 'worktree', 'add', '-q', '-b', 'three', '../three')
  assert.deepEqual(await find('three'), { three: 'three' })
  // One whose folder looks like a checkout.
  git('.', 'clone', '-q', '--bare', 'main', 'hub/.git')
  git('hub', 'worktree', 'add', '-q', '-b', 'four', '../four')
  assert.deepEqual(await find('four'), { four: 'four' })

  // Git still lists both of these.
  await rm(join(home, 'one'), { recursive: true })
  git('main', 'worktree', 'add', '-q', 'inside')
  await rename(join(home, 'main/inside/.git'), join(home, 'main/inside/was.git'))
  assert.deepEqual(await find('two'), { main: 'main', two: null })
  assert.equal(await find('one'), null)
})

test('a deleted folder still leads to the others, and a project that takes its path does not', async t => {
  const { home, git, branches } = await makeRepository(t)
  git('main', 'worktree', 'add', '-q', '../one')
  git('main', 'worktree', 'add', '-q', '../two')
  git('.', 'clone', '-q', 'main', 'stranger')
  git('stranger', 'worktree', 'add', '-q', '../strange')
  const diffs = new Map([join(home, 'one'), join(home, 'nowhere')].map(dir => [dir, {} as LiveDiff]))
  // A page is open only until the look that was asked for, so that none is under way while the folders change.
  let hasPage = true
  let setWorktrees = (_: Worktree[]) => {}
  const nextLook = () => new Promise<Worktree[]>(resolve => {
    hasPage = true
    setWorktrees = resolve
  })
  const first = nextLook()
  t.after(watchWorktrees({ diffs, hasPage: () => hasPage, setWorktrees: worktrees => { hasPage = false; setWorktrees(worktrees) } }, 10))
  assert.deepEqual(await branches(await first), { main: 'main', one: 'one', two: 'two' })

  // Both the open folder and one that was offered are replaced.
  for (const dir of ['one', 'two']) git('main', 'worktree', 'remove', `../${dir}`)
  await rename(join(home, 'stranger'), join(home, 'one'))
  git('.', 'clone', '-q', 'main', 'two')
  git('main', 'worktree', 'add', '-q', '../three')
  assert.deepEqual(await branches(await nextLook()), { main: 'main', three: 'three' })
})

test('a folder that two repositories list is offered for the one it belongs to', async t => {
  const { home, git } = await makeRepository(t)
  git('.', 'clone', '-q', 'main', 'second')
  git('main', 'worktree', 'add', '-q', '-b', 'deleted', '../tree')
  await rm(join(home, 'tree'), { recursive: true })
  git('second', 'worktree', 'add', '-q', '-b', 'there', '../tree')
  for (const repositories of [['main', 'second'], ['second', 'main']]) {
    const diffs = new Map(repositories.map(dir => [join(home, dir), {} as LiveDiff]))
    const found = await new Promise<Worktree[]>(resolve => {
      t.after(watchWorktrees({ diffs, hasPage: () => false, setWorktrees: resolve }))
    })
    assert.deepEqual(found.map(({ branch }) => branch).sort(), ['main', 'main', 'there'])
  }
})

test('changed files are counted one by one, without writing the index', async t => {
  const { home, git } = await makeRepository(t)
  const main = join(home, 'main')
  const index = join(main, '.git', 'index')
  const before = await readFile(index)
  // The index has another time for the file, which a status would correct.
  await utimes(join(main, 'a.ts'), 1, 1)
  const gitDir = (await sharedGitDir(main))!
  const count = async () => Object.values(await countChanges(await findWorktrees(gitDir)))
  assert.deepEqual(await count(), [0])
  assert.deepEqual(await readFile(index), before)

  git('main', 'worktree', 'add', '-q', '../tree')
  const tree = join(home, 'tree')
  await writeFile(join(tree, 'a.ts'), 'A\n')
  await mkdir(join(tree, 'new'))
  for (const file of ['b.ts', 'c.ts']) await writeFile(join(tree, 'new', file), 'new\n')
  assert.deepEqual(await count(), [0, 3])
  // Git's status has two lines for this one.
  git('tree', 'rm', '-q', '--cached', 'a.ts')
  assert.deepEqual(await count(), [0, 3])
})
