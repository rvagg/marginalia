import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmod, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { anchorLines, type Lines } from './code.js'
import { getCurrentDiff } from './diff.js'
import { Shelf } from './earlier.js'
import { countingGit } from './test-util/counting-git.js'
import { onlyDiff, openPage, openReview } from './test-util/review.js'
import { isPutAway } from './threads.js'

const HOUR = 60 * 60 * 1000
/** Twenty lines, enough to put its ends in hunks of their own. Each file has a word of its own, so that git doesn't take one for another. */
const file = (first = 'top', last = 'bottom', word = 'line') => [first, ...Array.from({ length: 18 }, (_, i) => `${word} ${i + 2}`), last, ''].join('\n')

/** A review of a project with a.ts and b.ts in its only commit. Threads are named by what they say. */
async function newReview(t: TestContext) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'marginalia-earlier-')))
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, encoding: 'utf-8', stdio: 'pipe' }).trim()
  const write = (name: string, text: string) => writeFile(join(dir, name), text)
  git('init', '-q', '-b', 'main')
  // Git for Windows may otherwise rewrite the files it checks out.
  git('config', 'core.autocrlf', 'false')
  await Promise.all([write('a.ts', file()), write('b.ts', file('top', 'bottom', 'row'))])
  git('add', '.')
  git('commit', '-q', '-m', 'start')

  const review = openReview({ ...await getCurrentDiff(dir), projectDir: dir })
  t.after(async () => {
    review.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  })

  let day = 10
  const said = (ids: string[]) => ids.map(id => review.threads.get(id)!.messages[0]!.text)
  return {
    review, git, write,
    /** Start threads, each answered an hour ago: on lines, on a file, or on nothing in particular. */
    async discuss(threads: Record<string, Lines | string | null>) {
      for (const [text, place] of Object.entries(threads)) {
        const about = place === null || typeof place === 'string' ? { file: place } : await anchorLines(dir, onlyDiff(review).text, place)
        const { id } = review.threads.open({ dir, ...about }, { from: 'user', text, at: Date.now() - HOUR })
        review.threads.add(id, { from: 'assistant', text: 'Done', at: Date.now() - HOUR })
      }
    },
    find: (text: string) => review.threads.all().find(({ messages }) => messages[0]!.text === text)!,
    /** Look at the project again, as polling does, and list the threads on show and those put away with each commit. */
    async look(base = onlyDiff(review).base) {
      await onlyDiff(review).setBase(base)
      return {
        shown: said(review.threads.list().map(({ id }) => id)),
        earlier: Object.fromEntries(review.threads.earlier().map(({ subject, threads }) => [subject, said(threads)]))
      }
    },
    /** Commit some files, or everything, as written a day after the last commit was. */
    commit(message: string, ...files: string[]) {
      git('add', ...files.length ? files : ['.'])
      git('commit', '-q', '-m', message, `--date=2026-01-${++day}T12:00:00Z`)
    },
    /** Commit a.ts as something other than what's in the working tree, as when only some of its changes are staged. */
    async commitPart(message: string, text: string, option = `--date=2026-01-${++day}T12:00:00Z`) {
      const edited = await readFile(join(dir, 'a.ts'), 'utf-8')
      await write('a.ts', text)
      git('add', 'a.ts')
      await write('a.ts', edited)
      git('commit', '-q', '-m', message, option)
    }
  }
}

test('a commit puts away the threads on what it took, and the last one the rest', async t => {
  const { discuss, look, write, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ 'line of a': { file: 'a.ts', line: 1 }, 'file a': 'a.ts', 'line of b': { file: 'b.ts', line: 1 }, general: null, elsewhere: 'c.ts' })

  commit('change a', 'a.ts')
  assert.deepEqual(await look(), {
    shown: ['line of b', 'general'],
    earlier: { 'change a': ['line of a', 'file a', 'elsewhere'] }
  })
  commit('change b')
  assert.deepEqual(await look(), {
    shown: [],
    earlier: { 'change b': ['line of b', 'general'], 'change a': ['line of a', 'file a', 'elsewhere'] }
  })
})

test('of several commits since the last look, a thread goes with the one that took its file', async t => {
  const { discuss, look, write, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ a: { file: 'a.ts', line: 1 }, b: 'b.ts', general: null })
  commit('change a', 'a.ts')
  commit('change b')
  assert.deepEqual((await look()).earlier, { 'change a': ['a'], 'change b': ['b', 'general'] })
})

test('a commit of part of a file takes only the threads on that part', async t => {
  const { discuss, find, look, write, commitPart } = await newReview(t)
  await write('a.ts', file('TOP\nmore', 'BOTTOM'))
  await look()
  await discuss({
    'new line': { file: 'a.ts', line: 1 },
    'old line': { file: 'a.ts', line: 1, side: 'left' },
    'both': { file: 'a.ts', start_line: 1, start_side: 'left', line: 2 },
    'with unchanged lines': { file: 'a.ts', start_line: 2, line: 5 },
    'all of it': { file: 'a.ts', start_line: 1, line: 21 },
    'unchanged': { file: 'a.ts', line: 4 },
    'bottom': { file: 'a.ts', line: 21 },
    'edited': { file: 'a.ts', line: 21 },
    'old bottom': { file: 'a.ts', line: 20, side: 'left' },
    'file': 'a.ts'
  })
  // The same line, in a copy that a drawing kept.
  await discuss({ copy: { file: 'a.ts', line: 1 } })
  find('copy').keptAt = 1
  await commitPart('top', file('TOP\nmore'))
  assert.deepEqual(await look(), {
    shown: ['all of it', 'unchanged', 'bottom', 'edited', 'old bottom', 'file', 'copy'],
    earlier: { top: ['new line', 'old line', 'both', 'with unchanged lines'] }
  })
})

test('a range with a deletion in it stays until that is committed', async t => {
  const { discuss, look, write, commitPart } = await newReview(t)
  // Without the first line, the tenth or the last, where a range has nothing above or below to tell it by.
  const cut = (middle: string) => file().replace('top\n', '').replace('line 10\n', '').replace('line 15', middle).replace('bottom\n', '')
  await write('a.ts', cut('fifteen'))
  await look()
  const [left, right] = ['left' as const, 'right' as const]
  const ranges = {
    'first line, and more': { file: 'a.ts', start_line: 1, start_side: left, line: 2 },
    'last line, and more': { file: 'a.ts', start_line: 16, start_side: right, line: 20, side: left },
    'starts with it': { file: 'a.ts', start_line: 10, start_side: left, line: 10 },
    'ends with it': { file: 'a.ts', start_line: 7, start_side: right, line: 10, side: left },
    'has it inside': { file: 'a.ts', start_line: 7, line: 10 }
  }
  await discuss(ranges)
  await commitPart('line 15', file().replace('line 15', 'fifteen'))
  assert.deepEqual(await look(), { shown: Object.keys(ranges), earlier: {} })
  // With another change to the file, so that it stays in the diff.
  await write('a.ts', cut('FIFTEEN'))
  await commitPart('deletions', cut('fifteen'))
  assert.deepEqual(await look(), { shown: [], earlier: { deletions: Object.keys(ranges) } })
})

test('of lines changed side by side, a commit takes only the threads on those it has', async t => {
  const { discuss, look, write, commitPart } = await newReview(t)
  await write('a.ts', file('TOP\nmore').replace('line 9\nline 10\n', '').replace('line 15\n', 'line 15\nnew 1\nnew 2\n'))
  await look()
  const deleted = (line: number, start_line = line): Lines => ({ file: 'a.ts', line, side: 'left', start_line, start_side: 'left' })
  await discuss({
    'line 9': deleted(9), 'line 10': deleted(10), 'lines 9 and 10': deleted(10, 9),
    'new 1': { file: 'a.ts', line: 15 }, 'new 2': { file: 'a.ts', line: 16 }, 'new 1 and 2': { file: 'a.ts', start_line: 15, line: 16 }
  })
  await commitPart('one of each', file().replace('line 9\n', '').replace('line 15\n', 'line 15\nnew 2\n'))
  assert.deepEqual(await look(), {
    shown: ['line 10', 'lines 9 and 10', 'new 1', 'new 1 and 2'],
    earlier: { 'one of each': ['line 9', 'new 2'] }
  })
})

test('lines swapped or indented stay until that is committed', async t => {
  const { discuss, look, write, commitPart } = await newReview(t)
  const edited = (last: string) => file('top', last).replace('line 4\nline 5\n', 'line 5\nline 4\n').replace('line 12', '  line 12')
  await write('a.ts', edited('BOTTOM'))
  await look()
  const threads = {
    'where it was': { file: 'a.ts', line: 4, side: 'left' as const },
    'where it is': { file: 'a.ts', line: 5 },
    'without its indent': { file: 'a.ts', line: 12, side: 'left' as const },
    indented: { file: 'a.ts', line: 12 }
  }
  await discuss(threads)
  await commitPart('bottom', file('top', 'BOTTOM'))
  assert.deepEqual(await look(), { shown: Object.keys(threads), earlier: {} })
  // With another change to the file, so that it stays in the diff.
  await write('a.ts', edited('Bottom'))
  await commitPart('the rest', edited('BOTTOM'))
  assert.deepEqual(await look(), { shown: [], earlier: { 'the rest': Object.keys(threads) } })
})

test('threads on stashed changes go with the next commit, and come back with the stash', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('TOP', 'BOTTOM'))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await write('new.ts', file('top', 'bottom', 'new'))
  await look()
  const stashed = { 'line of a': { file: 'a.ts', line: 1 }, 'edited since': { file: 'a.ts', line: 20 }, 'file a': 'a.ts', 'new file': { file: 'new.ts', line: 3 } }
  await discuss({ ...stashed, 'line of b': { file: 'b.ts', line: 1 } })
  await write('a.ts', file('TOP', 'Bottom'))
  const all = [...Object.keys(stashed), 'line of b']
  assert.deepEqual((await look()).shown, all)
  git('stash', 'push', '-q', '--include-untracked', 'a.ts', 'new.ts')
  assert.deepEqual((await look()).shown, all)
  commit('change b')
  assert.deepEqual(await look(), { shown: [], earlier: { 'change b': all } })
  // The file is in the diff again before the stash is.
  await write('a.ts', file().replace('line 10', 'ten'))
  assert.deepEqual((await look()).shown, [])
  await write('a.ts', file())
  git('stash', 'pop', '-q')
  assert.deepEqual(await look(), { shown: Object.keys(stashed), earlier: { 'change b': ['line of b'] } })
  commit('the rest')
  assert.deepEqual(await look(), { shown: [], earlier: { 'the rest': Object.keys(stashed), 'change b': ['line of b'] } })
})

test('threads come back whatever language their file is in', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('top\n\u4f60\u597d'))
  await look()
  await discuss({ file: 'a.ts', general: null })
  commit('change a')
  assert.deepEqual((await look()).shown, [])
  git('reset', '-q', 'HEAD~')
  await write('a.ts', file('top\n\u4f60\u597d', 'BOTTOM'))
  assert.deepEqual((await look()).shown, ['file', 'general'])
})

test('threads come back when all that returns is a bracket', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('top', 'bottom\n}'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 21 }, file: 'a.ts', general: null })
  const all = ['line', 'file', 'general']
  commit('add it')
  assert.deepEqual((await look()).shown, [])
  git('reset', '-q', 'HEAD~')
  assert.deepEqual((await look()).shown, all)
  // Without a commit to undo.
  git('stash', '-q')
  await write('b.ts', file('TOP', 'bottom', 'row'))
  commit('change b')
  await look()
  await write('b.ts', file('Top', 'bottom', 'row'))
  await look()
  commit('change b again')
  assert.deepEqual((await look()).shown, [])
  git('stash', 'pop', '-q')
  assert.deepEqual((await look()).shown, all)
})

test('a general thread comes back when an amend leaves out only a bracket', async t => {
  const { discuss, look, write, commit, commitPart } = await newReview(t)
  await write('a.ts', file('TOP', 'bottom\n}'))
  await look()
  await discuss({ top: { file: 'a.ts', line: 1 }, general: null })
  commit('change a')
  assert.deepEqual((await look()).shown, [])
  await commitPart('change a', file('TOP'), '--amend')
  assert.deepEqual(await look(), { shown: ['general'], earlier: { 'change a': ['top'] } })
})

test('threads come back when an amend leaves out a line that has since moved within its file', async t => {
  const { discuss, look, write, commit, commitPart } = await newReview(t)
  await write('a.ts', file('top\nUNIQUE'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 2 }, file: 'a.ts', general: null })
  commit('add')
  assert.deepEqual((await look()).shown, [])
  await write('a.ts', file('top', 'bottom\nUNIQUE'))
  await commitPart('amended', file('top', 'BOTTOM'), '--amend')
  assert.deepEqual((await look()).shown, ['line', 'file', 'general'])
})

test('threads on a line that was committed stay away when it moves, or another like it is added', async t => {
  const { discuss, look, write, commit } = await newReview(t)
  await write('a.ts', file('top\nUNIQUE'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 2 }, file: 'a.ts', general: null })
  commit('add')
  await look()
  for (const [first, last] of [['top', 'bottom\nUNIQUE'], ['top\nUNIQUE', 'bottom\nUNIQUE']]) {
    await write('a.ts', file(first, last))
    assert.deepEqual((await look()).shown, [])
  }
})

test('a thread on a line that moved within its file comes back with the move', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('bottom\ntop', 'end'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 } })
  commit('move it')
  assert.deepEqual((await look()).shown, [])
  git('reset', '-q', 'HEAD~')
  assert.deepEqual((await look()).shown, ['line'])
})

test('a line is found again though others were added above it as its commit was undone', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('top', 'BOTTOM'))
  await look()
  await discuss({ added: { file: 'a.ts', line: 20 }, deleted: { file: 'a.ts', line: 20, side: 'left' } })
  commit('change a')
  assert.deepEqual((await look()).shown, [])
  git('reset', '-q', 'HEAD~')
  await write('a.ts', file('top\nmore', 'BOTTOM'))
  assert.deepEqual((await look()).shown, ['added', 'deleted'])
})

test('a thread moves to an amended commit, though that has another message and changes its line again', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('TOP', 'BOTTOM'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 } })
  commit('change a')
  assert.deepEqual((await look()).shown, [])
  await write('a.ts', file('Top', 'BOTTOM'))
  git('commit', '-q', '-a', '--amend', '-m', 'change a better')
  await write('a.ts', file('Top', 'BOTTOM', 'row'))
  assert.deepEqual(await look(), { shown: [], earlier: { 'change a better': ['line'] } })
})

test('threads come back under the new name of a file that was renamed since', async t => {
  const { find, discuss, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 }, file: 'a.ts' })
  commit('change a')
  await look()
  git('mv', 'a.ts', 'c.ts')
  commit('rename')
  await look()
  await write('c.ts', file())
  commit('undo the change')
  await write('c.ts', file('TOP'))
  assert.deepEqual((await look()).shown, ['line', 'file'])
  assert.equal(find('line').file, 'c.ts')
})

test('threads come back under any name their file has had', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  git('mv', 'a.ts', 'c.ts')
  await write('c.ts', file('TOP'))
  await look()
  await discuss({ line: { file: 'c.ts', line: 1 }, file: 'c.ts' })
  commit('rename')
  await look()
  git('mv', 'c.ts', 'd.ts')
  commit('rename again')
  assert.deepEqual((await look()).shown, [])
  git('reset', '-q', '--hard', 'HEAD~2')
  git('rm', '-q', 'a.ts')
  commit('remove a')
  await write('c.ts', file('TOP'))
  assert.deepEqual((await look()).shown, ['line', 'file'])
})

test('a thread on a binary file stays when only another version of it is committed', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  await write('c.bin', 'one\0')
  commit('add c')
  await write('c.bin', 'two\0')
  git('add', 'c.bin')
  await write('c.bin', 'three\0')
  await look()
  await discuss({ file: 'c.bin' })
  git('commit', '-q', '-m', 'two')
  assert.deepEqual((await look()).shown, ['file'])
  commit('three')
  assert.deepEqual(await look(), { shown: [], earlier: { three: ['file'] } })
})

test('a thread shown with an older base goes back, whatever else its file has by then', async t => {
  const { discuss, look, write, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 }, file: 'a.ts' })
  commit('change a')
  const away = { shown: [], earlier: { 'change a': ['line', 'file'] } }
  assert.deepEqual(await look(), away)
  await write('a.ts', file('TOP', 'BOTTOM'))
  assert.deepEqual(await look(), away)
  assert.deepEqual((await look('HEAD~')).shown, ['line', 'file'])
  await write('a.ts', file('TOP', 'Bottom'))
  assert.deepEqual((await look()).shown, ['line', 'file'])
  assert.deepEqual(await look('HEAD'), away)
})

test('threads come back when their commit is undone and stashed, once the stash is back', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 }, file: 'a.ts', general: null })
  commit('change a')
  assert.deepEqual((await look()).shown, [])
  git('reset', '-q', '--soft', 'HEAD~')
  git('stash', '-q')
  assert.deepEqual((await look()).shown, [])
  git('stash', 'pop', '-q')
  assert.deepEqual((await look()).shown, ['line', 'file', 'general'])
})

test('of two lines alike, a thread stays on the one that is yet to be committed', async t => {
  const { discuss, look, write, commit, commitPart } = await newReview(t)
  await write('a.ts', file('top\n}'))
  commit('a bracket')
  await write('a.ts', file('top\nmore\n}\n}'))
  await look()
  await discuss({ more: { file: 'a.ts', line: 2 }, bracket: { file: 'a.ts', line: 3 } })
  await commitPart('more', file('top\nmore\n}'))
  assert.deepEqual(await look(), { shown: ['bracket'], earlier: { more: ['more'] } })
  commit('another bracket')
  assert.deepEqual(await look(), { shown: [], earlier: { 'another bracket': ['bracket'], more: ['more'] } })
})

test('a lone bracket that is added again brings back only the thread on it', async t => {
  const { discuss, look, write, commit } = await newReview(t)
  await write('a.ts', file('TOP', 'bottom\n}'))
  await look()
  await discuss({ bracket: { file: 'a.ts', line: 21 }, top: { file: 'a.ts', line: 1 }, file: 'a.ts' })
  commit('add it')
  await look()
  await write('a.ts', file('TOP'))
  commit('remove it')
  assert.deepEqual((await look()).shown, [])
  await write('a.ts', file('TOP\nmore', 'bottom\n}'))
  assert.deepEqual((await look()).shown, ['bracket'])
})

test('threads on changes that were undone go with the next commit, whatever else is stashed', async t => {
  const { review, discuss, look, write, git, commit } = await newReview(t)
  // The same file, but before the thread was started.
  await write('a.ts', file('Top'))
  execFileSync('git', ['stash', 'push', '-q'], { cwd: onlyDiff(review).projectDir, env: { ...process.env, GIT_COMMITTER_DATE: '2026-01-01T12:00:00Z' } })
  await write('a.ts', file('TOP'))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await write('c.ts', file('top', 'bottom', 'other'))
  await look()
  await discuss({ 'line of a': { file: 'a.ts', line: 1 }, 'file a': 'a.ts' })
  git('stash', 'push', '-q', '--include-untracked', 'c.ts')
  await write('a.ts', file())
  assert.deepEqual((await look()).shown, ['line of a', 'file a'])
  commit('change b')
  assert.deepEqual(await look(), { shown: [], earlier: { 'change b': ['line of a', 'file a'] } })
})

test('of several commits to a file, the last takes its threads, and undoing that brings back those it had', async t => {
  const { discuss, look, write, git, commit, commitPart } = await newReview(t)
  const version = (first: string, tenth: string, last: string, five: string) => file(first, last).replace('line 10\n', tenth).replace('line 5', five)
  await write('a.ts', version('TOP', '', 'BOTTOM', 'five'))
  await look()
  await discuss({
    top: { file: 'a.ts', line: 1 }, middle: { file: 'a.ts', line: 10, side: 'left' }, bottom: { file: 'a.ts', line: 19 },
    'undone and made again': { file: 'a.ts', line: 5 }, 'all of it': { file: 'a.ts', start_line: 1, line: 19 }, file: 'a.ts'
  })
  await commitPart('first', version('TOP', 'line 10\n', 'bottom', 'five'))
  await commitPart('second', version('TOP', '', 'bottom', 'line 5'))
  await commitPart('third', version('TOP', '', 'BOTTOM', 'five'))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  commit('change b')
  assert.deepEqual(await look(), { shown: [], earlier: { third: ['top', 'middle', 'bottom', 'undone and made again', 'all of it', 'file'] } })
  git('reset', '-q', 'HEAD~2')
  assert.deepEqual(await look(), { shown: ['bottom', 'undone and made again', 'all of it', 'file'], earlier: { third: ['top', 'middle'] } })
})

for (const [change, make] of Object.entries({
  rename: (dir: string) => rename(join(dir, 'a.ts'), join(dir, 'c.ts')),
  // Windows has no such mode to change.
  ...(process.platform !== 'win32' && { mode: (dir: string) => chmod(join(dir, 'a.ts'), 0o755) })
})) {
  test(`a commit of only a ${change} puts threads away`, async t => {
    const { review, discuss, look, commit } = await newReview(t)
    await make(onlyDiff(review).projectDir)
    await look()
    await discuss({ file: change === 'rename' ? 'c.ts' : 'a.ts', general: null })
    commit(`a ${change}`)
    assert.deepEqual(await look(), { shown: [], earlier: { [`a ${change}`]: ['file', 'general'] } })
  })

  test(`a commit of only a ${change} puts threads away though the file is edited again, and undoing it doesn't`, async t => {
    const { review, discuss, look, write, git, commit } = await newReview(t)
    const name = change === 'rename' ? 'c.ts' : 'a.ts'
    await make(onlyDiff(review).projectDir)
    await look()
    await discuss({ file: name, general: null })
    git('stash', '-q', '-u')
    await write('a.ts', file('TOP'))
    await write('b.ts', file('TOP', 'bottom', 'row'))
    commit('change b', 'b.ts')
    assert.deepEqual((await look()).shown, ['file', 'general'])

    git('checkout', '-q', 'a.ts')
    await make(onlyDiff(review).projectDir)
    await look()
    commit(`a ${change}`)
    await write(name, file('TOP'))
    assert.deepEqual(await look(), { shown: [], earlier: { [`a ${change}`]: ['file', 'general'] } })
  })

  test(`a commit of only a ${change} puts away the threads on what was undone`, async t => {
    const { review, discuss, look, write, git, commit } = await newReview(t)
    await make(onlyDiff(review).projectDir)
    await write('b.ts', file('TOP', 'bottom', 'row'))
    await look()
    await discuss({ undone: { file: 'b.ts', line: 1 } })
    git('checkout', '-q', 'b.ts')
    commit(`a ${change}`)
    assert.deepEqual((await look()).shown, [])
  })
}

test('a thread on an edit goes with it though the rename it came with is still to be committed', async t => {
  const { review, discuss, look, write, commit } = await newReview(t)
  const [before, after] = ['a.ts', 'c.ts'].map(name => join(onlyDiff(review).projectDir, name)) as [string, string]
  await rename(before, after)
  await write('c.ts', file('TOP'))
  await look()
  await discuss({ line: { file: 'c.ts', line: 1 }, file: 'c.ts' })
  await rename(after, before)
  commit('change a')
  await rename(before, after)
  assert.deepEqual(await look(), { shown: ['file'], earlier: { 'change a': ['line'] } })
})

for (const [what, edited] of [['only a rename', file()], ['a rename and an edit', file('TOP')], ['a rename and a new line', file('TOP\ntop')]] as const) {
  test(`threads on ${what} stay until the old name is gone too`, async t => {
    const { review, discuss, look, write, commit } = await newReview(t)
    await rename(join(onlyDiff(review).projectDir, 'a.ts'), join(onlyDiff(review).projectDir, 'c.ts'))
    await write('c.ts', edited)
    await look()
    await discuss({ file: 'c.ts', general: null })
    commit('add c', 'c.ts')
    assert.deepEqual((await look()).shown, ['file', 'general'])
    await write('c.ts', file('TOP', 'BOTTOM'))
    assert.deepEqual((await look()).shown, ['file', 'general'])
    commit('remove a')
    assert.deepEqual((await look()).shown, [])
  })

  test(`threads on ${what} stay until the new name is there too`, async t => {
    const { review, discuss, look, write, git, commit } = await newReview(t)
    await rename(join(onlyDiff(review).projectDir, 'a.ts'), join(onlyDiff(review).projectDir, 'c.ts'))
    await write('c.ts', edited)
    await look()
    await discuss({ file: 'c.ts', general: null })
    git('rm', '-q', '--cached', 'a.ts')
    git('commit', '-q', '-m', 'remove a')
    assert.deepEqual((await look()).shown, ['file', 'general'])
    commit('add c')
    assert.deepEqual((await look()).shown, [])
  })
}

test('threads on a rename follow it to another new name', async t => {
  const { review, discuss, find, look, write, commit } = await newReview(t)
  const move = (from: string, to: string) => rename(join(onlyDiff(review).projectDir, from), join(onlyDiff(review).projectDir, to))
  await move('a.ts', 'c.ts')
  await write('c.ts', file('TOP'))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ line: { file: 'c.ts', line: 1 }, file: 'c.ts' })
  await move('c.ts', 'd.ts')
  await look()
  assert.deepEqual([find('line').file, find('file').file], ['d.ts', 'd.ts'])

  await move('d.ts', 'e.ts')
  await write('e.ts', file())
  commit('rename a and change b')
  await write('e.ts', file('TOP'))
  assert.deepEqual((await look()).shown, ['line', 'file'])
  assert.deepEqual([find('line').file, find('file').file], ['e.ts', 'e.ts'])
  commit('change e')
  assert.deepEqual((await look()).shown, [])
})

test('threads on a rename go back to the old name when it is undone', async t => {
  const { review, discuss, find, look, write, commit } = await newReview(t)
  const move = (from: string, to: string) => rename(join(onlyDiff(review).projectDir, from), join(onlyDiff(review).projectDir, to))
  await move('a.ts', 'c.ts')
  await write('c.ts', file('TOP'))
  await look()
  await discuss({ line: { file: 'c.ts', line: 1 } })
  await move('c.ts', 'a.ts')
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  assert.equal(find('line').file, 'a.ts')
  commit('change b', 'b.ts')
  assert.deepEqual((await look()).shown, ['line'])
  commit('change a')
  assert.deepEqual((await look()).shown, [])
})

test('threads on a new file follow it to another name, whatever others are like it', async t => {
  const { review, discuss, find, look, write, commit } = await newReview(t)
  const lines = file('top', 'bottom', 'new').split('\n')
  await write('c.ts', lines.join('\n'))
  await Promise.all(['copy.ts', 'copy2.ts'].map(name => write(name, lines.join('\n'))))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ line: { file: 'c.ts', line: 5 }, file: 'c.ts' })
  await rename(join(onlyDiff(review).projectDir, 'c.ts'), join(onlyDiff(review).projectDir, 'd.ts'))
  await write('d.ts', file('TOP', 'bottom', 'new'))
  await write('a-part.ts', lines.slice(0, 15).join('\n'))
  commit('change b and add the copy', 'b.ts', 'copy.ts')
  assert.deepEqual((await look()).shown, ['line', 'file'])
  assert.deepEqual([find('line').file, find('file').file], ['d.ts', 'd.ts'])
  commit('add the rest')
  assert.deepEqual((await look()).shown, [])
})

test('threads on a new file that is dropped go with the next commit, though another new file has some of its lines', async t => {
  const { review, discuss, find, look, write, commit } = await newReview(t)
  const text = (...lines: string[]) => [...lines, '}', ' }', '  }', '   }', '    }', ''].join('\n')
  await write('c.ts', text('import x', 'const one = first()', 'const two = second()', 'const three = third()'))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ file: 'c.ts' })
  await rm(join(onlyDiff(review).projectDir, 'c.ts'))
  await write('d.ts', text('import x', 'let four = fourth()', 'let five = fifth()', 'let six = sixth()'))
  commit('change b', 'b.ts')
  assert.deepEqual((await look()).shown, [])
  assert.equal(find('file').file, 'c.ts')
})

test('threads on a rename follow it when it has no other change, and keep its name when the file is removed', async t => {
  const { review, discuss, find, look, commit } = await newReview(t)
  const move = (from: string, to: string) => rename(join(onlyDiff(review).projectDir, from), join(onlyDiff(review).projectDir, to))
  await move('a.ts', 'c.ts')
  await look()
  await discuss({ file: 'c.ts' })
  await move('c.ts', 'd.ts')
  assert.deepEqual((await look()).shown, ['file'])
  assert.equal(find('file').file, 'd.ts')
  await rm(join(onlyDiff(review).projectDir, 'd.ts'))
  commit('remove a')
  await look()
  assert.equal(find('file').file, 'd.ts')
})

for (const [what, edited] of Object.entries({
  'an added line': file('TOP'),
  'only deleted lines': file().replace('line 5\n', ''),
  'a few of many lines': file('TOP').replace('line 5\n', 'five\n')
})) {
  test(`threads on ${what} follow a file that moves when only its old name is committed as gone`, async t => {
    const { review, discuss, find, look, write, git, commit } = await newReview(t)
    await write('a.ts', edited)
    await write('b.ts', file('TOP', 'bottom', 'row'))
    await look()
    await discuss({ line: what === 'only deleted lines' ? { file: 'a.ts', line: 5, side: 'left' } : { file: 'a.ts', line: 1 }, file: 'a.ts', general: null })
    await rename(join(onlyDiff(review).projectDir, 'a.ts'), join(onlyDiff(review).projectDir, 'c.ts'))
    git('commit', '-q', '-a', '-m', 'tracked only')
    assert.deepEqual((await look()).shown, ['line', 'file', 'general'])
    assert.equal(find('file').file, 'c.ts')
    commit('add c')
    assert.deepEqual((await look()).shown, [])
  })
}

test('threads on a file that is moved and rewritten go when its old name is committed as gone', async t => {
  const { review, discuss, find, look, write, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 }, file: 'a.ts' })
  await rm(join(onlyDiff(review).projectDir, 'a.ts'))
  await write('c.ts', file('TOP', 'end', 'other'))
  assert.deepEqual((await look()).shown, ['line', 'file'])
  commit('remove a and change b', 'a.ts', 'b.ts')
  assert.deepEqual((await look()).shown, [])
  assert.equal(find('file').file, 'a.ts')
})

test('threads on only a rename follow the file to another name when the old one is committed as gone', async t => {
  const { review, discuss, find, look, write, git, commit } = await newReview(t)
  const move = (from: string, to: string) => rename(join(onlyDiff(review).projectDir, from), join(onlyDiff(review).projectDir, to))
  await move('a.ts', 'c.ts')
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ file: 'c.ts' })
  await move('c.ts', 'd.ts')
  git('commit', '-q', '-a', '-m', 'tracked only')
  assert.deepEqual((await look()).shown, ['file'])
  assert.equal(find('file').file, 'd.ts')
  commit('add d')
  assert.deepEqual((await look()).shown, [])
})

test('threads on a binary file come back when an amend has another version of it', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  await write('c.bin', 'one\0')
  commit('add c')
  await look()
  await write('c.bin', 'three\0')
  await look()
  await discuss({ file: 'c.bin', general: null })
  commit('three')
  assert.deepEqual((await look()).shown, [])
  await write('c.bin', 'two\0')
  git('add', 'c.bin')
  await write('c.bin', 'three\0')
  git('commit', '-q', '--amend', '--no-edit')
  assert.deepEqual((await look()).shown, ['file', 'general'])
})

test('threads on changes stay when git no longer connects the file they moved to', async t => {
  const { review, discuss, look, write, git, commit } = await newReview(t)
  const move = (from: string, to: string) => rename(join(onlyDiff(review).projectDir, from), join(onlyDiff(review).projectDir, to))
  await move('a.ts', 'c.ts')
  // Mostly deleted lines, which a new file doesn't show.
  await write('c.ts', file('TOP').replace(/^line \d\n/gm, ''))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ line: { file: 'c.ts', line: 1 }, file: 'c.ts', general: null })
  await move('c.ts', 'd.ts')
  await write('d.ts', file('TOP', 'BOTTOM').replace(/^line \d\n/gm, ''))
  git('rm', '-q', '--cached', 'a.ts')
  commit('remove a and change b', 'b.ts')
  assert.deepEqual((await look()).shown, ['line', 'file', 'general'])
  commit('add d')
  assert.deepEqual((await look()).shown, [])
})

test('a thread keeps its file when a copy is made of it, and the old name while a rename is still to be committed', async t => {
  const { review, discuss, find, look, write } = await newReview(t)
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ old: { file: 'a.ts', line: 1, side: 'left' }, file: 'a.ts' })
  await write('copy.ts', file('TOP'))
  await write('a.ts', file('TOP', 'BOTTOM'))
  await look()
  assert.equal(find('file').file, 'a.ts')
  await rm(join(onlyDiff(review).projectDir, 'copy.ts'))
  await rename(join(onlyDiff(review).projectDir, 'a.ts'), join(onlyDiff(review).projectDir, 'c.ts'))
  await look()
  await write('c.ts', file('TOP'))
  await look()
  assert.equal(find('old').file, 'a.ts')
})

for (const name of ['c.ts', 'd.ts']) {
  test(`threads known by the old name of a rename to c.ts take ${name} when only the old is committed as gone`, async t => {
    const { review, discuss, find, look, write, git, commit } = await newReview(t)
    const move = (from: string, to: string) => rename(join(onlyDiff(review).projectDir, from), join(onlyDiff(review).projectDir, to))
    await write('a.ts', file('TOP'))
    await write('b.ts', file('TOP', 'bottom', 'row'))
    await look()
    await discuss({ line: { file: 'a.ts', line: 1 }, file: 'a.ts' })
    await move('a.ts', 'c.ts')
    await look()
    if (name !== 'c.ts') await move('c.ts', name)
    git('commit', '-q', '-a', '-m', 'tracked only')
    assert.deepEqual((await look()).shown, ['line', 'file'])
    assert.deepEqual([find('line').file, find('file').file], [name, name])
    commit('add it')
    assert.deepEqual((await look()).shown, [])
  })
}

for (const line of ['}', 'return null']) {
  test(`of two lines with ${line} that are deleted, a commit of one puts away only the thread on that`, async t => {
    const { discuss, look, write, git, commit, commitPart } = await newReview(t)
    await write('a.ts', file(`top\n${line}`, `${line}\nbottom`))
    commit('add brackets')
    await look()
    await write('a.ts', file())
    await look()
    await discuss({ first: { file: 'a.ts', line: 2, side: 'left' }, second: { file: 'a.ts', line: 21, side: 'left' } })
    await commitPart('delete the first', file('top', `${line}\nbottom`))
    assert.deepEqual((await look()).shown, ['second'])
    commit('delete the second')
    assert.deepEqual((await look()).shown, [])
    git('reset', '-q', 'HEAD~2')
    await commitPart('delete the first again', file('top', `${line}\nbottom`))
    assert.deepEqual((await look()).shown, ['second'])
  })
}

test('of two lines alike that are added, a commit of one puts away only the thread on that', async t => {
  const { discuss, look, write, commitPart } = await newReview(t)
  await write('a.ts', file('top\nreturn null', 'return null\nbottom'))
  await look()
  await discuss({ first: { file: 'a.ts', line: 2 }, second: { file: 'a.ts', line: 21 } })
  await commitPart('add the first', file('top\nreturn null'))
  assert.deepEqual((await look()).shown, ['second'])
})

test('a thread on a binary file stays when another version is committed and the file changes again', async t => {
  const { discuss, look, write, commit } = await newReview(t)
  await write('c.bin', 'one\0')
  commit('add c')
  await look()
  await write('c.bin', 'two\0')
  await look()
  await discuss({ file: 'c.bin' })
  await write('c.bin', 'three\0')
  commit('three')
  await write('c.bin', 'four\0')
  assert.deepEqual((await look()).shown, ['file'])
})

test('a thread on what was undone stays away when all that returns is a bracket like one of its own', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('TOP\n  }'))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ file: 'a.ts' })
  git('checkout', '-q', 'a.ts')
  commit('change b')
  assert.deepEqual((await look()).shown, [])
  await write('a.ts', file('top', 'other\n  }'))
  await write('b.ts', file('Top', 'bottom', 'row'))
  commit('change b again', 'b.ts')
  assert.deepEqual((await look()).shown, [])
})

test('a thread whose line was edited away goes with its file', async t => {
  const { discuss, look, write, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ 'line of a': { file: 'a.ts', line: 1 } })
  await write('a.ts', file('TOP, but better'))
  assert.deepEqual((await look()).shown, ['line of a'])
  commit('change b', 'b.ts')
  assert.deepEqual((await look()).shown, ['line of a'])
  commit('change a')
  assert.deepEqual(await look(), { shown: [], earlier: { 'change a': ['line of a'] } })
})

test('new, deleted and renamed files take their threads with them', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  await write('new.ts', 'x\n')
  git('rm', '-q', 'a.ts')
  git('mv', 'b.ts', 'c.ts')
  await write('c.ts', file('TOP', 'bottom', 'row'))
  await write('left.ts', 'y\n')
  await look()
  await discuss({
    new: { file: 'new.ts', line: 1 }, deleted: { file: 'a.ts', line: 3, side: 'left' },
    renamed: { file: 'c.ts', line: 1 }, 'old name': { file: 'c.ts', line: 1, side: 'left' }, left: { file: 'left.ts', line: 1 }
  })
  commit('move things', 'c.ts', 'new.ts')
  assert.deepEqual(await look(), { shown: ['left'], earlier: { 'move things': ['new', 'deleted', 'renamed', 'old name'] } })
})

test('the first commit of a project puts its threads away', async t => {
  const { discuss, look, git, commit } = await newReview(t)
  git('update-ref', '-d', 'HEAD')
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 }, general: null })
  commit('begin')
  assert.deepEqual(await look(), { shown: [], earlier: { begin: ['line', 'general'] } })
})

test('a thread the agent has yet to answer stays, and so does an answer given since the commit', async t => {
  const { review, discuss, find, look, write, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ answered: 'a.ts', waiting: 'a.ts', settled: 'a.ts', late: 'a.ts' })
  review.threads.add(find('waiting').id, { from: 'user', text: 'And this?', at: Date.now() - HOUR })
  review.threads.add(find('settled').id, { from: 'user', text: 'Thanks', at: Date.now() - HOUR })
  review.threads.setResolved(find('settled').id, true)
  review.threads.add(find('late').id, { from: 'assistant', text: 'Committed', at: Date.now() + HOUR })
  commit('change a')
  assert.deepEqual(await look(), { shown: ['waiting', 'late'], earlier: { 'change a': ['answered', 'settled'] } })

  // Each goes with the next commit, once it has been answered and read.
  review.threads.add(find('waiting').id, { from: 'assistant', text: 'Done', at: Date.now() - HOUR })
  find('late').messages.at(-1)!.at = Date.now() - HOUR
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  commit('change b')
  assert.deepEqual((await look()).earlier, { 'change b': ['waiting', 'late'], 'change a': ['answered', 'settled'] })
})

test('a message brings a thread back', async t => {
  const { review, discuss, find, look, write, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ one: 'a.ts', two: 'a.ts', three: 'a.ts' })
  commit('change a')
  assert.deepEqual((await look()).shown, [])
  review.threads.add(find('one').id, { from: 'user', text: 'Wait', at: Date.now() })
  assert.equal(review.threads.bringBack(find('two').id), find('two'))
  assert.equal(review.threads.bringBack(find('two').id), undefined)
  assert.deepEqual(await look(), { shown: ['one', 'two'], earlier: { 'change a': ['three'] } })
})

test('a thread touched while it is being put away stays, and still follows its file', async t => {
  const { review, discuss, find, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ 'commented on': 'a.ts', reopened: 'a.ts', neither: 'a.ts' })
  review.threads.add(find('reopened').id, { from: 'user', text: 'Thanks', at: Date.now() - HOUR })
  review.threads.setResolved(find('reopened').id, true)
  git('mv', 'a.ts', 'c.ts')
  commit('rename a')
  const update = review.drawings.update.bind(review.drawings)
  // Runs once the threads' places are decided, before they're moved.
  review.drawings.update = code => {
    update(code)
    review.threads.add(find('commented on').id, { from: 'user', text: 'Wait', at: Date.now() })
    review.threads.setResolved(find('reopened').id, false)
  }
  assert.deepEqual(await look(), { shown: ['commented on', 'reopened'], earlier: { 'rename a': ['neither'] } })
  assert.deepEqual(['commented on', 'reopened'].map(name => find(name).file), ['c.ts', 'c.ts'])
})

test('a thread begun while others are being placed follows its file, and is about the changes it was begun on', async t => {
  const { review, discuss, find, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await look()
  const place = await anchorLines(onlyDiff(review).projectDir, onlyDiff(review).text, { file: 'a.ts', line: 1 })
  git('mv', 'a.ts', 'c.ts')
  commit('rename and change a')
  const update = review.drawings.update.bind(review.drawings)
  // Runs once the threads' places are decided, before they're moved.
  review.drawings.update = code => {
    update(code)
    review.threads.open({ dir: onlyDiff(review).projectDir, ...place }, { from: 'user', text: 'late', at: Date.now() - HOUR })
  }
  await discuss({ early: 'a.ts' })
  assert.deepEqual(await look(), { shown: ['late'], earlier: { 'rename and change a': ['early'] } })
  assert.equal(find('late').file, 'c.ts')
  review.drawings.update = update
  review.threads.add(find('late').id, { from: 'assistant', text: 'Done', at: Date.now() - HOUR })
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  commit('change b')
  assert.deepEqual((await look()).shown, [])
  assert.deepEqual((await look('HEAD~2')).shown, ['early', 'late'])
})

test('undoing a commit brings back its threads, and those alone', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  for (const name of ['a', 'b']) {
    await write(`${name}.ts`, file('TOP', 'bottom', name === 'a' ? 'line' : 'row'))
    await look()
    await discuss({ [`line of ${name}`]: { file: `${name}.ts`, line: 1 }, [`general, on ${name}`]: null })
    // Both in the same second, as a script's would be.
    git('commit', '-q', '-a', '-m', `change ${name}`, '--date=2026-01-01T12:00:00Z')
    await look()
  }
  git('reset', '-q', 'HEAD~')
  assert.deepEqual(await look(), { shown: ['line of b', 'general, on b'], earlier: { 'change a': ['line of a', 'general, on a'] } })
  commit('change b, again')
  assert.deepEqual((await look()).earlier, { 'change b, again': ['line of b', 'general, on b'], 'change a': ['line of a', 'general, on a'] })
  // This also undoes the edits, so the diff has nothing for them to be about.
  git('reset', '-q', '--hard', 'HEAD~')
  assert.deepEqual((await look()).shown, [])
})

test('an older base has the threads of every commit since, for as long as it is the base', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  git('switch', '-q', '-c', 'topic')
  await write('a.ts', file('TOP'))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 }, general: null })
  commit('change a', 'a.ts')
  await look()
  commit('change b')
  const putAway = { shown: [], earlier: { 'change b': ['general'], 'change a': ['line'] } }
  assert.deepEqual(await look(), putAway)

  await write('b.ts', file('Top', 'bottom', 'row'))
  assert.deepEqual(await look('main'), { shown: ['line', 'general'], earlier: {} })
  // However much is committed, all of it is still in this diff.
  commit('change b more', '.')
  assert.deepEqual(await look(), { shown: ['line', 'general'], earlier: {} })
  await write('b.ts', file('TOp', 'bottom', 'row'))
  assert.deepEqual(await look('HEAD'), putAway)
})

test('a rebase or an amend leaves threads where they are, under the commit as it is then', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  git('switch', '-q', '-c', 'topic')
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ committed: { file: 'a.ts', line: 1 } })
  commit('change a')
  await look()
  git('commit', '-q', '--amend', '-m', 'change a, properly')
  assert.deepEqual(await look(), { shown: [], earlier: { 'change a, properly': ['committed'] } })

  await write('b.ts', file('top', 'BOTTOM', 'row'))
  await look()
  await discuss({ uncommitted: { file: 'b.ts', line: 20 }, general: null })
  git('stash', '-q')
  git('switch', '-q', 'main')
  await write('b.ts', file('TOP', 'bottom', 'row'))
  commit('change b')
  git('switch', '-q', 'topic')
  git('rebase', '-q', 'main')
  const { shown, earlier } = await look()
  assert.deepEqual([shown, earlier], [['uncommitted', 'general'], { 'change a, properly': ['committed'] }])
  git('stash', 'pop', '-q')
  assert.deepEqual((await look()).shown, ['uncommitted', 'general'])
  assert.deepEqual((await look('main')).shown, ['committed', 'uncommitted', 'general'])
})

test('a thread follows its file when only the rename is committed', async t => {
  const { find, discuss, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('TOP', 'BOTTOM'))
  await look()
  await discuss({ 'before the rename': { file: 'a.ts', line: 1 } })
  await write('a.ts', file())
  git('mv', 'a.ts', 'c.ts')
  await write('c.ts', file('TOP', 'BOTTOM'))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ deleted: { file: 'a.ts', line: 1, side: 'left' }, added: { file: 'c.ts', line: 20 }, file: 'c.ts' })
  const all = ['before the rename', 'deleted', 'added', 'file']
  // One on a copy of the file, which has the name it had then.
  await discuss({ copy: 'a.ts' })
  find('copy').keptAt = 1
  commit('rename', 'b.ts')
  assert.deepEqual(await look(), { shown: [...all, 'copy'], earlier: {} })
  assert.deepEqual([...all, 'copy'].map(name => find(name).file), ['c.ts', 'c.ts', 'c.ts', 'c.ts', 'a.ts'])
  find('copy').file = 'c.ts'
  await write('b.ts', file('Top', 'bottom', 'row'))
  await look()
  commit('change b', 'b.ts')
  assert.deepEqual(await look(), { shown: [...all, 'copy'], earlier: {} })
  commit('change c')
  assert.deepEqual(await look(), { shown: [], earlier: { 'change c': [...all, 'copy'] } })
})

test('a thread follows its file through a rename that is pulled', async t => {
  const { find, discuss, look, write, git, commit } = await newReview(t)
  git('switch', '-q', '-c', 'other')
  git('mv', 'a.ts', 'c.ts')
  commit('rename')
  git('switch', '-q', 'main')
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 }, file: 'a.ts' })
  git('stash', '-q')
  git('merge', '-q', '--ff-only', 'other')
  const shown = ['line', 'file']
  assert.deepEqual(await look(), { shown, earlier: {} })
  // While its changes are stashed, and once they're back.
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  commit('change b', 'b.ts')
  assert.deepEqual(await look(), { shown: [], earlier: { 'change b': shown } })
  git('stash', 'pop', '-q')
  assert.deepEqual((await look()).shown, shown)
  await write('b.ts', file('Top', 'bottom', 'row'))
  await look()
  commit('change b again', 'b.ts')
  assert.deepEqual(await look(), { shown, earlier: {} })
  assert.equal(find('line').file, 'c.ts')
})

const redo: Record<string, (git: (...args: string[]) => string, look: () => Promise<unknown>) => unknown> = {
  amended(git) {
    git('reset', '-q', 'HEAD~', '--', 'a.ts')
    git('commit', '-q', '--amend', '-m', 'only b')
  },
  'undone and made again'(git) {
    git('reset', '-q', 'HEAD~')
    git('commit', '-q', '-m', 'only b', 'b.ts')
  },
  async 'undone, and later made again as it was'(git, look) {
    git('reset', '-q', 'HEAD~')
    await look()
    git('commit', '-q', '-C', 'ORIG_HEAD', 'b.ts')
  }
}
for (const [how, make] of Object.entries(redo)) {
  test(`threads come back when their file is left out of a commit that is ${how}`, async t => {
    const { discuss, look, write, git, commit } = await newReview(t)
    await write('a.ts', file('TOP', 'BOTTOM'))
    await write('b.ts', file('TOP', 'bottom', 'row'))
    await look()
    const about = { 'line of a': { file: 'a.ts', line: 1 }, 'old line of a': { file: 'a.ts', line: 1, side: 'left' as const }, 'edited since': { file: 'a.ts', line: 20 }, 'file a': 'a.ts', general: null }
    await discuss({ ...about, 'line of b': { file: 'b.ts', line: 1 } })
    await write('a.ts', file('TOP', 'Bottom'))
    await look()
    commit('only b')
    assert.deepEqual((await look()).shown, [])
    await make(git, look)
    assert.deepEqual(await look(), { shown: Object.keys(about), earlier: { 'only b': ['line of b'] } })
    commit('and a')
    assert.deepEqual(await look(), { shown: [], earlier: { 'and a': Object.keys(about), 'only b': ['line of b'] } })
  })
}

test('a file left out of an amend has its thread back, even if it was edited again by then', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ 'file a': 'a.ts', 'file b': 'b.ts' })
  commit('both')
  await look()
  await write('a.ts', file('TOP', 'BOTTOM'))
  assert.deepEqual((await look()).shown, [])
  redo.amended!(git, look)
  assert.deepEqual(await look(), { shown: ['file a'], earlier: { 'only b': ['file b'] } })
})

test('an amend brings back only the threads on what it leaves out', async t => {
  const { discuss, look, write, git, commit, commitPart } = await newReview(t)
  await write('a.ts', file('TOP', 'BOTTOM'))
  await look()
  await discuss({ top: { file: 'a.ts', line: 1 }, bottom: { file: 'a.ts', line: 20 }, file: 'a.ts', general: null })
  const all = ['top', 'bottom', 'file', 'general']
  commit('change a')
  assert.deepEqual((await look()).shown, [])

  // With more changes to the file, first none and then some of them amended in.
  await write('a.ts', file('TOP\nmore', 'BOTTOM').replace('line 10', 'ten'))
  await look()
  git('commit', '-q', '--amend', '-m', 'the same')
  assert.deepEqual(await look(), { shown: [], earlier: { 'the same': all } })
  await commitPart('more', file('TOP\nmore', 'BOTTOM'), '--amend')
  assert.deepEqual(await look(), { shown: [], earlier: { more: all } })

  await write('a.ts', file('TOP', 'BOTTOM'))
  await commitPart('top', file('TOP', 'BOTTOM'), '--amend')
  await look()
  await commitPart('top', file('TOP'), '--amend')
  assert.deepEqual(await look(), { shown: ['bottom', 'file', 'general'], earlier: { top: ['top'] } })
})

test('threads move to the commit made in place of theirs, and come back when that is undone', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 }, file: 'a.ts', general: null })
  const all = ['line', 'file', 'general']
  commit('first')
  await look()
  git('reset', '-q', 'HEAD~')
  commit('second')
  assert.deepEqual(await look(), { shown: [], earlier: { second: all } })
  git('reset', '-q', 'HEAD~')
  assert.deepEqual(await look(), { shown: all, earlier: {} })
})

test('an amend that leaves out a line brings its thread back, though it takes the line beside it', async t => {
  const { discuss, look, write, commitPart } = await newReview(t)
  const without = (...lines: number[]) => lines.reduce((text, line) => text.replace(`line ${line}\n`, ''), file())
  await write('a.ts', without(9, 10, 15))
  await look()
  const deleted = (line: number) => ({ file: 'a.ts', line, side: 'left' as const })
  await discuss({ 'line 9': deleted(9), 'line 10': deleted(10) })
  await commitPart('both', without(9, 10))
  assert.deepEqual(await look(), { shown: [], earlier: { both: ['line 9', 'line 10'] } })
  await commitPart('one', without(9), '--amend')
  assert.deepEqual(await look(), { shown: ['line 10'], earlier: { one: ['line 9'] } })
})

test('a thread follows its file through a rename that nobody saw before it was committed', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('TOP', 'BOTTOM'))
  await look()
  await discuss({ deleted: { file: 'a.ts', line: 1, side: 'left' }, added: { file: 'a.ts', line: 20 }, file: 'a.ts' })
  await write('a.ts', file())
  git('mv', 'a.ts', 'c.ts')
  commit('rename')
  await write('c.ts', file('TOP', 'BOTTOM'))
  const shown = ['deleted', 'added', 'file']
  assert.deepEqual(await look(), { shown, earlier: {} })
  commit('change c')
  assert.deepEqual(await look(), { shown: [], earlier: { 'change c': shown } })
})

test('of several commits, a thread goes with the last on its file, whatever that was called by then', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('TOP', 'BOTTOM'))
  await look()
  await discuss({ top: { file: 'a.ts', line: 1 }, bottom: { file: 'a.ts', line: 20, side: 'left' }, file: 'a.ts', general: null })
  await write('a.ts', file('TOP'))
  commit('top')
  git('mv', 'a.ts', 'b2.ts')
  commit('rename')
  git('mv', 'b2.ts', 'c.ts')
  await write('c.ts', file('TOP', 'BOTTOM'))
  commit('bottom')
  await write('b.ts', file('TOP', 'bottom', 'row'))
  commit('change b')
  assert.deepEqual(await look(), { shown: [], earlier: { bottom: ['top', 'bottom', 'file'], 'change b': ['general'] } })
})

for (const [how, { again, under }] of Object.entries({
  'with its own message and time': { again: ['-C', 'ORIG_HEAD'], under: 'first half' }, 'as something new': { again: ['-m', 'first half'], under: 'second half' }
})) {
  test(`when a commit is split, ${how}, undoing the second half brings back the threads on that`, async t => {
    const { discuss, look, write, git, commit } = await newReview(t)
    await write('a.ts', file('TOP', 'BOTTOM'))
    await write('b.ts', file('TOP', 'bottom', 'row'))
    await look()
    await discuss({ top: { file: 'a.ts', line: 1 }, bottom: { file: 'a.ts', line: 20 }, 'file a': 'a.ts', 'file b': 'b.ts', general: null })
    const second = ['bottom', 'file a', 'file b', 'general']
    commit('first half')
    assert.deepEqual((await look()).shown, [])
    git('reset', '-q', 'HEAD~')
    await write('a.ts', file('TOP'))
    git('add', 'a.ts')
    git('commit', '-q', ...again)
    await write('a.ts', file('TOP', 'BOTTOM'))
    commit('second half')
    assert.deepEqual(await look(), { shown: [], earlier: { [under]: ['top', ...second] } })
    git('reset', '-q', 'HEAD~')
    assert.deepEqual(await look(), { shown: second, earlier: { [under]: ['top'] } })
  })
}

test('a deleted line stays while its file is committed under a new name and not yet removed from the old', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  git('mv', 'a.ts', 'c.ts')
  await write('c.ts', file('TOP'))
  await look()
  await discuss({ deleted: { file: 'a.ts', line: 1, side: 'left' }, both: { file: 'c.ts', start_line: 1, start_side: 'left', line: 1 }, added: { file: 'c.ts', line: 1 }, file: 'c.ts' })
  git('reset', '-q')
  commit('add c', 'c.ts')
  const rest = ['deleted', 'both', 'file']
  assert.deepEqual(await look(), { shown: rest, earlier: { 'add c': ['added'] } })
  commit('remove a')
  assert.deepEqual(await look(), { shown: [], earlier: { 'remove a': rest, 'add c': ['added'] } })
})

test('the first commit of a project can be made again without some of its changes', async t => {
  const { discuss, look, git, commit } = await newReview(t)
  git('update-ref', '-d', 'HEAD')
  await look()
  await discuss({ a: { file: 'a.ts', line: 1 }, b: { file: 'b.ts', line: 1 }, general: null })
  commit('begin')
  assert.deepEqual((await look()).shown, [])
  git('rm', '-q', '--cached', 'a.ts')
  git('commit', '-q', '--amend', '-m', 'begin with b')
  assert.deepEqual(await look(), { shown: ['a', 'general'], earlier: { 'begin with b': ['b'] } })
})

test('a deleted line stays when its file is renamed and rewritten, but still has the line', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ deleted: { file: 'a.ts', line: 1, side: 'left' } })
  git('mv', 'a.ts', 'c.ts')
  await write('c.ts', file('top', 'bottom', 'nothing like it'))
  commit('rewrite')
  await write('c.ts', file('TOP', 'bottom', 'nothing like it'))
  assert.deepEqual((await look()).shown, ['deleted'])
})

test('threads on a file come back when its commit is made again without its new name, its mode or its binary content', async t => {
  const { review, discuss, look, write, git, commit } = await newReview(t)
  const modes = process.platform !== 'win32'
  await write('c.bin', 'one\0')
  commit('add c')
  git('mv', 'a.ts', 'd.ts')
  await write('d.ts', file('TOP'))
  await write('b.ts', file('top', 'BOTTOM', 'row'))
  if (modes) await chmod(join(onlyDiff(review).projectDir, 'b.ts'), 0o755)
  await write('c.bin', 'two\0')
  await look()
  const files = { renamed: 'd.ts', ...(modes && { mode: 'b.ts' }), binary: 'c.bin' }
  await discuss(files)
  const all = Object.keys(files)
  commit('all')
  assert.deepEqual((await look()).shown, [])
  git('reset', '-q', 'HEAD~')
  commit('all again')
  assert.deepEqual(await look(), { shown: [], earlier: { 'all again': all } })

  git('reset', '-q', 'HEAD~')
  await rename(join(onlyDiff(review).projectDir, 'd.ts'), join(onlyDiff(review).projectDir, 'a.ts'))
  if (modes) await chmod(join(onlyDiff(review).projectDir, 'b.ts'), 0o644)
  commit('only the lines', 'a.ts', 'b.ts')
  await rename(join(onlyDiff(review).projectDir, 'a.ts'), join(onlyDiff(review).projectDir, 'd.ts'))
  if (modes) await chmod(join(onlyDiff(review).projectDir, 'b.ts'), 0o755)
  assert.deepEqual(await look(), { shown: all, earlier: {} })
})

test('a thread comes back when its line is left out of a commit made under the old name of its file', async t => {
  const { review, discuss, look, write, git } = await newReview(t)
  git('mv', 'a.ts', 'c.ts')
  await write('c.ts', file('TOP', 'BOTTOM'))
  await look()
  await discuss({ top: { file: 'c.ts', line: 1 }, bottom: { file: 'c.ts', line: 20 } })
  const commitOld = async (text: string, ...options: string[]) => {
    await write('a.ts', text)
    git('reset', '-q')
    git('add', 'a.ts')
    await rm(join(onlyDiff(review).projectDir, 'a.ts'))
    git('commit', '-q', ...options)
  }
  await commitOld(file('TOP'), '-m', 'top')
  assert.deepEqual(await look(), { shown: ['bottom'], earlier: { top: ['top'] } })
  await commitOld(file('top', 'BOTTOM'), '--amend', '-m', 'bottom')
  assert.deepEqual(await look(), { shown: ['top'], earlier: { bottom: ['bottom'] } })
})

test('threads come back when several commits are made again as one that leaves out some of their changes', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ a: { file: 'a.ts', line: 1 }, b: { file: 'b.ts', line: 1 }, general: null })
  commit('change a', 'a.ts')
  await look()
  commit('change b')
  await look()
  git('mv', 'a.ts', 'c.ts')
  commit('rename')
  assert.deepEqual(await look(), { shown: [], earlier: { 'change b': ['b', 'general'], 'change a': ['a'] } })
  git('reset', '-q', 'HEAD~3')
  commit('only b', 'b.ts')
  assert.deepEqual(await look(), { shown: ['a', 'general'], earlier: { 'only b': ['b'] } })
})

test('a rebase leaves a thread where it is, though its line was changed again since and its file has other changes', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  git('switch', '-q', '-c', 'topic')
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 } })
  commit('first')
  await look()
  await write('a.ts', file('Top'))
  commit('second')
  git('switch', '-q', 'main')
  await write('b.ts', file('TOP', 'bottom', 'row'))
  commit('change b')
  git('switch', '-q', 'topic')
  await write('a.ts', file('Top', 'BOTTOM'))
  await look()
  git('rebase', '-q', '--autostash', 'main')
  assert.deepEqual(await look(), { shown: [], earlier: { first: ['line'] } })
  git('reset', '-q', 'HEAD~2')
  assert.deepEqual((await look()).shown, ['line'])
})

test('an answer given since the last look stays, as the reviewer may not have read it', async t => {
  const { review, discuss, find, look, write, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ read: 'a.ts', unread: 'a.ts' })
  const answer = (name: string) => review.threads.add(find(name).id, { from: 'assistant', text: 'Committing', at: Date.now() })
  answer('read')
  await sleep(2)
  // The diff is as it was.
  await look()
  answer('unread')
  commit('change a')
  assert.deepEqual(await look(), { shown: ['unread'], earlier: { 'change a': ['read'] } })
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  commit('change b')
  assert.deepEqual(await look(), { shown: [], earlier: { 'change b': ['unread'], 'change a': ['read'] } })
})

test('a merge that leaves out a change leaves its threads', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  git('switch', '-q', '-c', 'other')
  await write('a.ts', file('TOP'))
  commit('top elsewhere')
  git('switch', '-q', 'main')
  await write('b.ts', file('TOP', 'bottom', 'row'))
  commit('change b')
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 }, file: 'a.ts' })
  git('stash', '-q')
  git('merge', '-q', '--no-ff', '--no-commit', 'other')
  git('restore', '--source=HEAD', '--staged', '--worktree', 'a.ts')
  git('commit', '-q', '-m', 'merge, without it')
  git('stash', 'pop', '-q')
  assert.deepEqual(await look(), { shown: ['line', 'file'], earlier: {} })
})

test('a thread reopened with an older base stays when the base is what it was', async t => {
  const { review, look, write, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await look()
  const { id } = review.threads.open({ dir: onlyDiff(review).projectDir, file: 'a.ts' }, { from: 'user', text: 'mine', at: Date.now() - HOUR })
  review.threads.setResolved(id, true)
  commit('change a')
  assert.deepEqual((await look()).shown, [])
  assert.deepEqual((await look('HEAD~')).shown, ['mine'])
  review.threads.setResolved(id, false)
  assert.deepEqual((await look('HEAD')).shown, ['mine'])
})

test('threads come back though git has deleted the commit that was undone, and go on being put away', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 }, 'file a': 'a.ts', general: null, 'file b': 'b.ts' })
  commit('change both')
  assert.deepEqual((await look()).shown, [])
  git('reset', '-q', '--hard', 'HEAD~')
  git('update-ref', '-d', 'ORIG_HEAD')
  git('reflog', 'expire', '--expire=now', '--all')
  git('prune', '--expire=now')
  await write('a.ts', file('TOP', 'BOTTOM'))
  const shown = ['line', 'file a', 'general']
  assert.deepEqual(await look(), { shown, earlier: { 'change both': ['file b'] } })
  commit('change a')
  assert.deepEqual(await look(), { shown: [], earlier: { 'change a': shown, 'change both': ['file b'] } })
})

test('threads are placed again when another diff is kept meanwhile, as when the base is changed during a poll', async t => {
  const { review, discuss, find, look, write, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 } })
  const [dir, threads] = [onlyDiff(review).projectDir, review.threads.all()]
  const before = { ...await getCurrentDiff(dir), at: Date.now() }
  const shelf = new Shelf(before)
  commit('change a')
  const committed = await shelf.place(dir, threads, { ...await getCurrentDiff(dir), at: Date.now() })
  const olderBase = shelf.place(dir, threads, { ...await getCurrentDiff(dir, 'HEAD~'), at: Date.now() })
  shelf.keep(committed, threads)
  assert.equal(isPutAway(find('line')), true)
  shelf.keep(await olderBase, threads)
  assert.equal(isPutAway(find('line')), false)
})

test('a thread stays with its own commit when another has the same message and time, and follows it when both are rebased', async t => {
  const { review, discuss, look, write, git, commit } = await newReview(t)
  const update = () => { git('commit', '-q', '-a', '-m', 'update', '--date=2026-02-01T12:00:00Z') }
  const headings = () => Object.fromEntries(review.threads.earlier().map(({ hash, threads: [id] }) => [review.threads.get(id!)!.messages[0]!.text, hash]))
  git('switch', '-q', '-c', 'topic')
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ a: { file: 'a.ts', line: 1 } })
  update()
  await look()
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ b: { file: 'b.ts', line: 1 } })
  update()
  await look()
  assert.deepEqual(headings(), { a: git('rev-parse', 'HEAD~'), b: git('rev-parse', 'HEAD') })
  git('switch', '-q', 'main')
  await write('new.ts', 'x\n')
  commit('add new')
  git('switch', '-q', 'topic')
  git('rebase', '-q', 'main')
  assert.deepEqual((await look()).shown, [])
  assert.deepEqual(headings(), { a: git('rev-parse', 'HEAD~'), b: git('rev-parse', 'HEAD') })
})

test('of rebased commits written at the same time, a thread goes with the one that has the message of its own', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  git('switch', '-q', '-c', 'topic')
  for (const [first, message] of [['TOP', 'one'], ['Top', 'two']] as const) {
    await write('a.ts', file(first))
    await look()
    await discuss({ [message]: { file: 'a.ts', line: 1 } })
    git('commit', '-q', '-a', '-m', message, '--date=2026-02-01T12:00:00Z')
    await look()
  }
  const away = { shown: [], earlier: { one: ['one'], two: ['two'] } }
  assert.deepEqual(await look(), away)
  git('switch', '-q', 'main')
  await write('new.ts', 'x\n')
  commit('add new')
  git('switch', '-q', 'topic')
  git('rebase', '-q', 'main')
  assert.deepEqual(await look(), away)
})

test('a thread keeps its commit while that exists, though a later one is amended', async t => {
  const { review, discuss, look, write, git, commit } = await newReview(t)
  const headings = () => review.threads.earlier().map(({ hash }) => hash)
  await write('a.ts', file('TOP'))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 }, file: 'a.ts' })
  commit('change a', 'a.ts')
  commit('change b')
  await look()
  const own = git('rev-parse', 'HEAD~')
  assert.deepEqual(headings(), [own])
  git('commit', '-q', '--amend', '-m', 'change only b')
  assert.deepEqual((await look()).shown, [])
  assert.deepEqual(headings(), [own])
})

test('a thread whose commit was thrown away stays away when its file is edited later', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 } })
  commit('change a')
  await look()
  git('reset', '-q', '--hard', 'HEAD~')
  assert.deepEqual((await look()).shown, [])
  await write('a.ts', file('top', 'BOTTOM'))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  commit('change b', 'b.ts')
  assert.deepEqual((await look()).shown, [])
})

test('a rebase seen halfway still finds the commit it makes anew', async t => {
  const { review, discuss, look, write, git, commit } = await newReview(t)
  git('switch', '-q', '-c', 'topic')
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 }, general: null })
  commit('change a')
  await look()
  git('switch', '-q', 'main')
  await write('b.ts', file('TOP', 'bottom', 'row'))
  commit('change b')
  assert.deepEqual((await look()).shown, [])
  git('cherry-pick', 'topic')
  assert.deepEqual((await look()).shown, [])
  assert.deepEqual(review.threads.earlier().map(({ hash }) => hash), [git('rev-parse', 'HEAD')])
})

test("another branch doesn't bring back what this one committed", async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  git('switch', '-q', '-c', 'other')
  await write('b.ts', file('OTHER', 'bottom', 'row'))
  commit('change b elsewhere')
  git('switch', '-q', 'main')
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ general: null })
  commit('change a')
  await look()
  await write('new.ts', 'x\n')
  git('switch', '-q', 'other')
  assert.deepEqual(await look(), { shown: [], earlier: { 'change a': ['general'] } })
})

test('what is stashed is not committed, whatever arrives or is switched to meanwhile', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  git('switch', '-q', '-c', 'other')
  await write('a.ts', file('top', 'OTHER'))
  commit('change a elsewhere')
  git('switch', '-q', 'main')
  await look()
  await write('a.ts', file('TOP\nmore'))
  await look()
  const threads = { line: { file: 'a.ts', line: 1 }, deleted: { file: 'a.ts', line: 1, side: 'left' as const }, file: 'a.ts', general: null }
  await discuss(threads)
  const all = Object.keys(threads)

  git('stash', '-q')
  git('merge', '-q', '--ff-only', 'other')
  assert.deepEqual((await look()).shown, all)
  git('stash', 'pop', '-q')
  assert.deepEqual((await look()).shown, all)
})

test('the diff is kept up when git cannot say what was committed, and the threads catch up with the next', async t => {
  const { review, discuss, look, write, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 } })
  commit('change a')
  const place = t.mock.method(Shelf.prototype, 'place', () => Promise.reject(new Error('git took too long')))
  assert.deepEqual((await look()).shown, ['line'])
  assert.equal(onlyDiff(review).text, '')
  place.mock.restore()
  await write('b.ts', file('TOP', 'bottom', 'row'))
  assert.deepEqual(await look(), { shown: [], earlier: { 'change a': ['line'] } })
})

test('threads are placed at the next look after git fails, though the diff is the same', async t => {
  const { review, discuss, look, write, git, commit } = await newReview(t)
  const messages = openPage(review)
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 } })
  commit('change a')
  assert.deepEqual((await look()).shown, [])
  git('reset', '-q', 'HEAD~')
  const place = t.mock.method(Shelf.prototype, 'place', () => Promise.reject(new Error('git took too long')))
  assert.deepEqual((await look()).shown, [])
  place.mock.restore()

  const sent = () => messages.map(({ type }) => type).filter(type => type === 'threads' || type === 'diff')
  messages.length = 0
  onlyDiff(review).follow()
  while (!sent().includes('diff')) await sleep(20, undefined, { signal: t.signal })
  assert.deepEqual(review.threads.list().map(({ messages }) => messages[0]!.text), ['line'])
  await onlyDiff(review).refresh()
  assert.deepEqual(sent(), ['threads', 'diff'])
  assert.deepEqual(Object.keys(messages.find(({ type }) => type === 'diff')!).sort(), ['base', 'branch', 'diff', 'dir', 'from', 'type'])
})

test('threads on a rename come back when an amend keeps only the old name\'s removal and the file has moved again', async t => {
  const { review, discuss, find, look, git, commit } = await newReview(t)
  git('mv', 'a.ts', 'c.ts')
  await look()
  await discuss({ file: 'c.ts', general: null })
  commit('rename a')
  assert.deepEqual((await look()).shown, [])
  await rename(join(onlyDiff(review).projectDir, 'c.ts'), join(onlyDiff(review).projectDir, 'd.ts'))
  git('commit', '-q', '-a', '--amend', '--no-edit')
  assert.deepEqual((await look()).shown, ['file', 'general'])
  assert.equal(find('file').file, 'd.ts')
  commit('add d')
  assert.deepEqual((await look()).shown, [])
})

for (const from of ['a.ts', 'new.ts']) {
  test(`threads on ${from === 'a.ts' ? 'a rename' : 'a new file'} stay away when the file is renamed after its commit`, async t => {
    const { review, discuss, look, write, commit } = await newReview(t)
    const move = (from: string, to: string) => rename(join(onlyDiff(review).projectDir, from), join(onlyDiff(review).projectDir, to))
    if (from === 'new.ts') await write(from, file('top', 'bottom', 'new'))
    await move(from, 'c.ts')
    await look()
    await discuss({ file: 'c.ts', general: null })
    commit('add c')
    assert.deepEqual((await look()).shown, [])
    await move('c.ts', 'd.ts')
    assert.deepEqual((await look()).shown, [])
    commit('rename c')
    assert.deepEqual((await look()).shown, [])
  })
}

test('a thread follows a binary file that is moved with other content than the last commit has', async t => {
  const { review, discuss, find, look, write, git, commit } = await newReview(t)
  await write('old.bin', 'one\0')
  commit('add old')
  await write('old.bin', 'completely different\0')
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ file: 'old.bin' })
  await rename(join(onlyDiff(review).projectDir, 'old.bin'), join(onlyDiff(review).projectDir, 'new.bin'))
  assert.deepEqual((await look()).shown, ['file'])
  assert.equal(find('file').file, 'new.bin')
  git('commit', '-q', '-a', '-m', 'tracked only')
  assert.deepEqual((await look()).shown, ['file'])
  commit('add new')
  assert.deepEqual((await look()).shown, [])
})

test('threads on a rename follow the file to the name it is committed with, though it was rewritten since', async t => {
  const { review, discuss, find, look, write, commit } = await newReview(t)
  const move = (from: string, to: string) => rename(join(onlyDiff(review).projectDir, from), join(onlyDiff(review).projectDir, to))
  await move('a.ts', 'c.ts')
  await write('c.ts', file('TOP'))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ line: { file: 'c.ts', line: 1 }, file: 'c.ts' })
  await move('c.ts', 'd.ts')
  await write('d.ts', file())
  commit('rename a and change b')
  await write('d.ts', file('TOP', 'end', 'other'))
  assert.deepEqual((await look()).shown, ['line', 'file'])
  assert.deepEqual([find('line').file, find('file').file], ['d.ts', 'd.ts'])
  commit('finish d')
  assert.deepEqual((await look()).shown, [])
})

test('threads on a line that is moved stay away when another like it is added after the commit', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('bottom\ntop', 'end'))
  commit('start with an end')
  await look()
  await write('a.ts', file('top', 'bottom\nend'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 20 }, old: { file: 'a.ts', line: 1, side: 'left' }, file: 'a.ts', general: null })
  commit('move bottom')
  assert.deepEqual((await look()).shown, [])
  await write('a.ts', file('top', 'bottom\nend\nbottom'))
  assert.deepEqual((await look()).shown, [])
  git('reset', '-q', 'HEAD~')
  assert.deepEqual((await look()).shown, ['line', 'old', 'file', 'general'])
})

test('a thread on a line that repeats another stays away when the other is replaced and one more is added', async t => {
  const { discuss, look, write, commit } = await newReview(t)
  await write('a.ts', file('top', 'bottom\ntop'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 21 } })
  commit('add another top')
  await look()
  await write('a.ts', file('changed', 'bottom\ntop'))
  commit('replace the first top')
  await look()
  await write('a.ts', file('changed', 'bottom\ntop').replace('line 10\n', 'line 10\ntop\n'))
  assert.deepEqual((await look()).shown, [])
})

for (const [what, word] of [['small', 'line'], ['large', 'a line that is long enough for git, with the number']] as const) {
  for (const isCommitted of what === 'small' ? [true] : [true, false]) {
    test(`threads follow a ${what} file whose rename is ${isCommitted ? 'committed' : 'yet to be committed'} when another takes its old name`, async t => {
      const { review, discuss, find, look, write, commit } = await newReview(t)
      await write('a.ts', file('top', 'end', word))
      commit('start with a')
      await write('a.ts', file('TOP', 'end', word))
      await look()
      await discuss({ line: { file: 'a.ts', line: 1 }, file: 'a.ts' })
      await rename(join(onlyDiff(review).projectDir, 'a.ts'), join(onlyDiff(review).projectDir, 'a-main.ts'))
      if (isCommitted) {
        await write('a-main.ts', file('top', 'end', word))
        commit('rename a')
        await write('a-main.ts', file('TOP', 'end', word))
      }
      await write('a.ts', "export * from './a-main.js'\n")
      assert.deepEqual((await look()).shown, ['line', 'file'])
      assert.deepEqual([find('line').file, find('file').file], ['a-main.ts', 'a-main.ts'])
      commit('add another a', 'a.ts')
      assert.deepEqual((await look()).shown, ['line', 'file'])
      commit('finish the rename')
      assert.deepEqual((await look()).shown, [])
    })
  }
}

test('threads known by the old name of a rename take the new one when that is committed first', async t => {
  const { review, discuss, find, look, write, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 }, file: 'a.ts' })
  await rename(join(onlyDiff(review).projectDir, 'a.ts'), join(onlyDiff(review).projectDir, 'c.ts'))
  await look()
  await write('c.ts', file())
  commit('add c', 'c.ts')
  await write('c.ts', file('TOP'))
  assert.deepEqual((await look()).shown, ['line', 'file'])
  assert.deepEqual([find('line').file, find('file').file], ['c.ts', 'c.ts'])
  commit('remove a', 'a.ts')
  assert.deepEqual((await look()).shown, ['line', 'file'])
  commit('change c')
  assert.deepEqual((await look()).shown, [])
})

test('threads stay with a file that is still there when a copy of it is committed under another name', async t => {
  const { review, discuss, find, look, write, commit } = await newReview(t)
  await rename(join(onlyDiff(review).projectDir, 'a.ts'), join(onlyDiff(review).projectDir, 'c.ts'))
  await write('c.ts', file('TOP'))
  await look()
  await discuss({ line: { file: 'c.ts', line: 1 }, file: 'c.ts' })
  await write('d.ts', file())
  commit('rename a to d', 'a.ts', 'd.ts')
  assert.deepEqual((await look()).shown, ['line', 'file'])
  assert.deepEqual([find('line').file, find('file').file], ['c.ts', 'c.ts'])
})

test('threads come back with a file that was renamed twice and deleted, when it is restored under the name they were on', async t => {
  const { review, discuss, look, write, git, commit } = await newReview(t)
  git('mv', 'a.ts', 'c.ts')
  await write('c.ts', file('TOP'))
  await look()
  await discuss({ line: { file: 'c.ts', line: 1 }, file: 'c.ts' })
  commit('rename a')
  assert.deepEqual((await look()).shown, [])
  git('mv', 'c.ts', 'd.ts')
  commit('rename c')
  await look()
  await rm(join(onlyDiff(review).projectDir, 'd.ts'))
  commit('delete d')
  assert.deepEqual((await look()).shown, [])
  await write('c.ts', file('TOP'))
  assert.deepEqual((await look()).shown, ['line', 'file'])
})

test('threads follow a file that moves once git can write the working tree again', async t => {
  const { review, discuss, find, look, write, git } = await newReview(t)
  await write('a.ts', file('TOP\none\ntwo'))
  review.open({ ...await getCurrentDiff(onlyDiff(review).projectDir), tree: undefined, projectDir: onlyDiff(review).projectDir, base: undefined, reviewer: null, token: '', title: undefined })
  await discuss({ file: 'a.ts' })
  await look()
  await rename(join(onlyDiff(review).projectDir, 'a.ts'), join(onlyDiff(review).projectDir, 'c.ts'))
  await write('c.ts', file('TOP'))
  git('commit', '-q', '-a', '-m', 'tracked only')
  assert.deepEqual((await look()).shown, ['file'])
  assert.equal(find('file').file, 'c.ts')
})

test('threads are placed without the last working tree when git has deleted it', async t => {
  const { review, discuss, find, look, write, git, commit } = await newReview(t)
  await write('c.ts', file('TOP'))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ file: 'c.ts', other: 'b.ts' })
  await rename(join(onlyDiff(review).projectDir, 'c.ts'), join(onlyDiff(review).projectDir, 'd.ts'))
  git('prune', '--expire=now')
  assert.deepEqual((await look()).shown, ['file', 'other'])
  assert.equal(find('file').file, 'c.ts')
  commit('change b', 'b.ts')
  assert.deepEqual((await look()).shown, [])
})

test('a file that is added and renamed is found once both are committed', async t => {
  const { review, discuss, find, look, write, git, commit } = await newReview(t)
  await write('c.ts', file('top', 'bottom', 'new'))
  await look()
  await discuss({ line: { file: 'c.ts', line: 5 }, file: 'c.ts' })
  await rename(join(onlyDiff(review).projectDir, 'c.ts'), join(onlyDiff(review).projectDir, 'd.ts'))
  commit('add d')
  assert.deepEqual(await look(), { shown: [], earlier: { 'add d': ['line', 'file'] } })
  assert.equal(find('file').file, 'd.ts')
  git('reset', '-q', 'HEAD~')
  assert.deepEqual((await look()).shown, ['line', 'file'])
})

for (const [what, text] of [['renamed', file('top', 'bottom', 'new')], ['renamed and edited', file('TOP', 'bottom', 'new')]] as const) {
  test(`threads come back when the commit of a new file is undone and the file ${what}`, async t => {
    const { review, discuss, find, look, write, git, commit } = await newReview(t)
    await write('c.ts', file('top', 'bottom', 'new'))
    await look()
    await discuss({ line: { file: 'c.ts', line: 5 }, file: 'c.ts', general: null })
    commit('add c')
    assert.deepEqual((await look()).shown, [])
    git('reset', '-q', 'HEAD~')
    await rename(join(onlyDiff(review).projectDir, 'c.ts'), join(onlyDiff(review).projectDir, 'd.ts'))
    await write('d.ts', text)
    assert.deepEqual((await look()).shown, ['line', 'file', 'general'])
    assert.equal(find('file').file, 'd.ts')
    commit('add d')
    assert.deepEqual((await look()).shown, [])
  })
}

test('threads follow a file that moves and loses some of their lines when only its old name is committed as gone', async t => {
  const { review, discuss, find, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('TOP\none\ntwo'))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 }, file: 'a.ts' })
  await look()
  await rename(join(onlyDiff(review).projectDir, 'a.ts'), join(onlyDiff(review).projectDir, 'c.ts'))
  await write('c.ts', file('TOP'))
  git('commit', '-q', '-a', '-m', 'tracked only')
  assert.deepEqual((await look()).shown, ['line', 'file'])
  assert.equal(find('file').file, 'c.ts')
  commit('add c')
  assert.deepEqual((await look()).shown, [])
})

test('threads on a new file follow it when it is renamed, edited and committed at once', async t => {
  const { review, discuss, find, look, write, git, commit } = await newReview(t)
  await write('c.ts', file('top', 'bottom', 'new'))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ line: { file: 'c.ts', line: 5 }, file: 'c.ts' })
  await rename(join(onlyDiff(review).projectDir, 'c.ts'), join(onlyDiff(review).projectDir, 'd.ts'))
  await write('d.ts', file('TOP', 'bottom', 'new'))
  commit('b and d')
  assert.deepEqual((await look()).shown, [])
  git('reset', '-q', 'HEAD~')
  assert.deepEqual((await look()).shown, ['line', 'file'])
  assert.equal(find('file').file, 'd.ts')
})

test('threads follow a file that is moved when the diff shows only that its old name is gone', async t => {
  const { review, discuss, find, look, write, commit } = await newReview(t)
  await write('a.ts', 'one\n')
  await write('b.ts', file('TOP', 'bottom', 'row'))
  commit('shorten a', 'a.ts')
  await write('a.ts', file('TOP'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 }, file: 'a.ts' })
  await rename(join(onlyDiff(review).projectDir, 'a.ts'), join(onlyDiff(review).projectDir, 'c.ts'))
  assert.deepEqual((await look()).shown, ['line', 'file'])
  assert.deepEqual([find('line').file, find('file').file], ['c.ts', 'c.ts'])
  commit('remove a and change b', 'a.ts', 'b.ts')
  assert.deepEqual((await look()).shown, ['line', 'file'])
  commit('add c')
  assert.deepEqual((await look()).shown, [])
})

test('threads follow a file whose rename is committed, though it was rewritten since', async t => {
  const { review, discuss, find, look, write, commit } = await newReview(t)
  await write('a.ts', file('TOP'))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ line: { file: 'a.ts', line: 1 }, file: 'a.ts' })
  await rm(join(onlyDiff(review).projectDir, 'a.ts'))
  await write('c.ts', file('top'))
  commit('rename a and change b')
  await write('c.ts', file('TOP', 'end', 'other'))
  assert.deepEqual((await look()).shown, ['line', 'file'])
  assert.equal(find('file').file, 'c.ts')
})

test('a thread on a deleted bracket comes back when lines above it are uncommitted as well', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('top', '}\nbottom'))
  commit('add a bracket')
  await write('a.ts', file('one\ntwo\ntop', '}\nbottom'))
  commit('add lines')
  await write('a.ts', file('one\ntwo\ntop'))
  await look()
  await discuss({ bracket: { file: 'a.ts', line: 22, side: 'left' } })
  commit('remove the bracket')
  assert.deepEqual((await look()).shown, [])
  git('reset', '-q', 'HEAD~2')
  assert.deepEqual((await look()).shown, ['bracket'])
})

test('a thread on a bracket comes back though git has deleted the version it was on', async t => {
  const { discuss, look, write, git, commit } = await newReview(t)
  await write('a.ts', file('top\n}'))
  await look()
  await discuss({ bracket: { file: 'a.ts', line: 2 } })
  await write('a.ts', file('top\n}', 'end'))
  commit('change a')
  assert.deepEqual((await look()).shown, [])
  git('prune', '--expire=now')
  git('reset', '-q', 'HEAD~')
  assert.deepEqual((await look()).shown, ['bracket'])
})

test('threads go back to the old name when a rename is undone, though a new file has their line', async t => {
  const { review, discuss, find, look, write } = await newReview(t)
  const move = (from: string, to: string) => rename(join(onlyDiff(review).projectDir, from), join(onlyDiff(review).projectDir, to))
  await move('a.ts', 'c.ts')
  await write('c.ts', file('TOP'))
  await look()
  await discuss({ line: { file: 'c.ts', line: 1 }, file: 'c.ts' })
  await move('c.ts', 'a.ts')
  await write('d.ts', 'TOP\n')
  await look()
  assert.deepEqual([find('line').file, find('file').file], ['a.ts', 'a.ts'])
})

test('threads follow the files of a large folder that is renamed', async t => {
  const { review, discuss, find, look, write, commit } = await newReview(t)
  const names = Array.from({ length: 800 }, (_, i) => `f${i}.ts`)
  await Promise.all(names.map((name, i) => write(name, `import x\n${name}\nexport ${i}\n`)))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  await look()
  await discuss({ general: null, first: names[0]!, last: names.at(-1)! })
  await Promise.all(names.map((name, i) => rename(join(onlyDiff(review).projectDir, name), join(onlyDiff(review).projectDir, `moved-${name}`)).then(() => write(`moved-${name}`, `import x\n${name}\nexport ${i}\nedited\n`))))
  commit('change b', 'b.ts')
  assert.deepEqual((await look()).shown, ['general', 'first', 'last'])
  assert.deepEqual([find('first').file, find('last').file], ['moved-f0.ts', 'moved-f799.ts'])
})

test('few commands run at once, however many files there are', { skip: process.platform === 'win32' }, async t => {
  const { review, discuss, look, write, commit } = await newReview(t)
  const names = Array.from({ length: 40 }, (_, i) => `new${i}.ts`)
  const writeAll = (first: string) => Promise.all(names.map(name => write(name, file(first, 'bottom', name))))
  await writeAll('top')
  await look()
  await discuss({ general: null, ...Object.fromEntries(names.map(name => [name, name])) })
  const git = countingGit(t)
  commit('add one', names[0]!)
  await look()
  assert.ok(git.most() <= 8, `${git.most()} ran at once with most files still in the diff`)
  // Undone, so the diff doesn't say what the commit has.
  await Promise.all(names.map(name => rm(join(onlyDiff(review).projectDir, name))))
  await write('b.ts', file('TOP', 'bottom', 'row'))
  commit('change b', 'b.ts')
  await look()
  assert.ok(git.most() <= 8, `${git.most()} ran at once with every file to look up`)
  await writeAll('top')
  await look()
  // Committed as something other than what was last seen, so their versions have to be compared.
  await writeAll('TOP')
  commit('add the rest')
  await look()
  assert.ok(git.most() > 1 && git.most() <= 8, `${git.most()} ran at once with every file to compare`)
})
