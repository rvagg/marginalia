import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { anchorLines, excerptKey, followCode, keepChanges, moveRange, readCode, type Hunk } from './code.js'

test('data-code names a file, a line, a range or the rest of a file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-code-'))
  try {
    await mkdir(join(dir, 'project/src'), { recursive: true })
    const project = join(dir, 'project')
    await writeFile(join(dir, 'secret'), 'x\n')
    await writeFile(join(project, 'src/a.ts'), 'one\ntwo\nthree\n')
    await writeFile(join(project, 'a & b.ts'), 'only')
    await writeFile(join(project, 'empty'), '')
    await writeFile(join(project, 'image'), 'a\0b')
    await writeFile(join(project, 'long'), 'x\n'.repeat(5001))

    const { excerpts, sources } = await readCode(project, `
      <div data-code="src/a.ts"></div><div data-code='src/a.ts:2'></div><div data-code="./src/a.ts:2-99" data-mark="2,3-9"></div>
      <div data-code=src/a.ts:3- title="a > b"></div><div data-code="a &amp; b.ts"></div><div data-code="long:2-5001"></div>`)
    assert.deepEqual(excerpts, {
      [excerptKey('src/a.ts')]: { source: 'src/a.ts', range: [1, 3], marks: [], toEnd: true },
      [excerptKey('src/a.ts:2')]: { source: 'src/a.ts', range: [2, 2], marks: [] },
      [excerptKey('./src/a.ts:2-99', null, '2,3-9')]: { source: 'src/a.ts', range: [2, 3], marks: [[2, 2], [3, 9]] },
      [excerptKey('src/a.ts:3-')]: { source: 'src/a.ts', range: [3, 3], marks: [], toEnd: true },
      [excerptKey('a & b.ts')]: { source: 'a & b.ts', range: [1, 1], marks: [], toEnd: true },
      [excerptKey('long:2-5001')]: { source: 'long', range: [2, 5001], marks: [] }
    })
    assert.deepEqual(sources['src/a.ts'], { file: 'src/a.ts', text: 'one\ntwo\nthree\n', live: true })

    const refused: Record<string, RegExp> = {
      'gone.ts': /can't read it \(ENOENT\)/,
      'src/a.ts:4-9': /the file has 3 lines/,
      'src/a.ts:3-2': /first to last/,
      'src/a.ts:0-2': /count from 1/,
      '../secret': /a file in the project/,
      '': /a file in the project/,
      empty: /the file is empty/,
      image: /isn't a text file/,
      long: /that's 5001 lines/
    }
    for (const [ref, why] of Object.entries(refused)) {
      await assert.rejects(readCode(project, `<div data-code="${ref}"></div>`), why, ref)
    }
    for (const html of ['<p>No code</p>', '<code>&lt;div data-code="gone.ts"&gt;</code>', '<p>Write data-code="gone.ts"</p>']) {
      assert.deepEqual(await readCode(project, html), { excerpts: {}, sources: {} }, html)
    }
    assert.deepEqual(Object.keys((await readCode(project, '<div class="card"\n  data-code="long:1" data-mark="1">')).excerpts), [excerptKey('long:1', null, '1')])
  } finally {
    await rm(dir, { recursive: true })
  }
})

test('data-ref shows a file at a commit, or keeps it as it is', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-code-'))
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, encoding: 'utf8' }).trim()
  try {
    git('init', '-q', '-b', 'main')
    await writeFile(join(dir, 'a.ts'), 'old\n')
    git('add', 'a.ts')
    git('commit', '-q', '-m', 'first')
    const first = git('rev-parse', 'HEAD')
    git('tag', '-a', 'v1', '-m', 'annotated')
    await writeFile(join(dir, 'a.ts'), 'new\n')

    const code = await readCode(dir, '<p data-code="a.ts" data-ref="v1"></p><p data-code="a.ts" data-ref="now"></p><p data-code="a.ts"></p>')
    assert.deepEqual(code.excerpts[excerptKey('a.ts', 'v1')]?.source, `a.ts@${first}`)
    assert.deepEqual(code.sources[`a.ts@${first}`], { file: 'a.ts', text: 'old\n', live: false, commit: first, ref: 'v1' })
    const { keptAt, ...kept } = code.sources['a.ts@now']!
    assert.deepEqual(kept, { file: 'a.ts', text: 'new\n', live: false })
    assert.ok(Date.now() - keptAt! < 60_000)

    // Only the live one follows an edit.
    await writeFile(join(dir, 'a.ts'), 'newer\n')
    git('tag', '-f', 'v1', '-m', 'moved', git('commit-tree', '-m', 'empty', git('mktree', '--missing')))
    const after = await followCode(dir, code)
    assert.deepEqual(Object.values(after.sources).map(({ text }) => text), ['old\n', 'new\n', 'newer\n'])

    // Only the copy takes its part of the diff, and only once.
    const part = (file: string) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-old\n+new\n`
    keepChanges(after, { diff: part('b.ts') + part('a.ts'), from: first })
    keepChanges(after, { diff: '', from: 'later' })
    assert.deepEqual(Object.values(after.sources).map(({ changes, from }) => [changes, from]), [[undefined, undefined], [part('a.ts'), first], [undefined, undefined]])

    // Drawn again, it still has the copy it kept.
    const again = await readCode(dir, '<p data-code="a.ts:1" data-ref="now"></p><p data-code="a.ts"></p>', after.sources)
    assert.deepEqual(Object.values(again.sources).map(({ text, changes }) => [text, changes]), [['new\n', part('a.ts')], ['newer\n', undefined]])

    await assert.rejects(readCode(dir, '<p data-code="a.ts" data-ref="gone"></p>'), /data-ref="gone": git finds no commit "gone"/)
    await assert.rejects(readCode(dir, '<p data-code="a.ts" data-ref="HEAD^{tree}"></p>'), /git finds no commit/)
    await assert.rejects(readCode(dir, '<p data-code="b.ts" data-ref="main"></p>'), /no such file in commit [0-9a-f]{7}/)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('an excerpt keeps to its code through edits, and to its last sight of it once deleted', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-code-'))
  const file = join(dir, 'a.ts')
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`)
  const write = (edited: string[]) => writeFile(file, edited.join('\n') + '\n')
  try {
    await write(lines)
    const drawn = await readCode(dir, '<p data-code="a.ts:10-14" data-mark="12"></p><p data-code="a.ts"></p><p data-code="a.ts:25-"></p>')
    const [part, whole, rest] = [excerptKey('a.ts:10-14', null, '12'), excerptKey('a.ts'), excerptKey('a.ts:25-')]
    const follow = async (edited: string[]) => {
      await write(edited)
      return followCode(dir, drawn)
    }
    assert.deepEqual(await followCode(dir, drawn), drawn)

    // Two separate edits at once: one above it, and one that lengthens the line marked in it.
    const edited = [...lines.slice(0, 2), 'a', 'b', ...lines.slice(2, 11), 'line 12, longer', 'and more', ...lines.slice(12)]
    const moved = await follow(edited)
    assert.deepEqual(moved.excerpts[part], { source: 'a.ts', range: [12, 17], marks: [[14, 15]] })
    assert.deepEqual(moved.excerpts[whole]?.range, [1, 33])
    assert.deepEqual(moved.excerpts[rest]?.range, [28, 33])
    assert.equal(moved.sources['a.ts']?.text, edited.join('\n') + '\n')

    const indented = await follow([...lines.slice(0, 5), ...['a', 'b', ...lines.slice(5)].map(line => '  ' + line)])
    assert.deepEqual(indented.excerpts[part]?.range, [12, 16])

    const cut = await follow([...lines.slice(0, 8), ...lines.slice(16)])
    assert.deepEqual(cut.excerpts[part], { source: 'a.ts@drawn', range: [10, 14], marks: [[12, 12]], gone: true })
    assert.deepEqual(cut.sources['a.ts@drawn'], { file: 'a.ts', text: lines.join('\n') + '\n', live: false })
    assert.deepEqual(cut.excerpts[whole]?.range, [1, 22])

    await rm(file)
    const gone = await followCode(dir, drawn)
    assert.deepEqual([Object.keys(gone.sources), Object.values(gone.excerpts).every(excerpt => excerpt.gone)], [['a.ts@drawn'], true])
    assert.deepEqual(await follow(lines), drawn)
  } finally {
    await rm(dir, { recursive: true })
  }
})

test('anchorLines places a comment by number, on either side of the diff or outside it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-code-'))
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, encoding: 'utf-8' })
  try {
    git('init', '-q')
    const lines = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`)
    await writeFile(join(dir, 'old name.ts'), lines.join('\n') + '\n')
    await writeFile(join(dir, 'gone.ts'), 'a\nb\n')
    await writeFile(join(dir, 'same.ts'), 'x\ny\n')
    git('add', '.')
    git('commit', '-qm', 'one')
    git('mv', 'old name.ts', 'new.ts')
    await writeFile(join(dir, 'new.ts'), ['added', ...lines.with(5, 'changed')].join('\n') + '\n')
    git('rm', '-q', 'gone.ts')
    const diff = git('diff', '-M', 'HEAD')

    const on = { side: 'right', anchor: { line: 7, text: 'changed', before: ['line 5', 'line 4', 'line 3'], after: ['line 7', 'line 8', 'line 9'] } }
    assert.deepEqual(await anchorLines(dir, diff, { file: 'new.ts', line: 7 }), { file: 'new.ts', ...on, inDiff: true })
    // A deleted line is read at its old path, as when the reviewer comments on one.
    const deleted = { side: 'left', anchor: { line: 6, text: 'line 6', before: ['line 5', 'line 4', 'line 3'], after: ['line 7', 'line 8', 'line 9'] } }
    assert.deepEqual(await anchorLines(dir, diff, { file: 'new.ts', line: 6, side: 'left' }), { file: 'old name.ts', ...deleted, inDiff: true })
    assert.deepEqual(await anchorLines(dir, diff, { file: 'old name.ts', line: 7, start_line: 6, start_side: 'left' }),
      { file: 'new.ts', ...on, start: deleted, code: 'line 6\nchanged', inDiff: true })
    const { file, side, code } = await anchorLines(dir, diff, { file: 'gone.ts', line: 2, side: 'left', start_line: 1 })
    assert.deepEqual([file, side, code], ['gone.ts', 'left', 'a\nb'])
    assert.deepEqual(await anchorLines(dir, diff, { file: './same.ts', line: 2 }),
      { file: 'same.ts', side: 'right', anchor: { line: 2, text: 'y', before: ['x'], after: [] }, inDiff: false })

    for (const [lines, why] of [
      [{ file: 'new.ts', line: 14 }, /new\.ts has 13 lines/],
      [{ file: 'new.ts', line: 5, side: 'left' }, /the diff doesn't delete line 5 of old name\.ts/],
      [{ file: 'same.ts', line: 1, side: 'left' }, /the diff doesn't delete line 1/],
      [{ file: 'new.ts', line: 3, start_line: 4 }, /start above its last line/],
      [{ file: 'gone.ts', line: 1 }, /can't read it \(ENOENT\)/],
      [{ file: '../x', line: 1 }, /a file in the project/]
    ] as const) await assert.rejects(anchorLines(dir, diff, lines), why)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('moveRange takes in what replaced its lines, and not what was added beside them', () => {
  const hunk = (oldStart: number, oldCount: number, newStart: number, newCount: number): Hunk => ({ oldStart, oldCount, newStart, newCount })
  const cases: Array<[string, Hunk[], [number, number] | null]> = [
    ['nothing changed', [], [10, 14]],
    ['added directly above', [hunk(10, 0, 10, 3)], [13, 17]],
    ['added directly below', [hunk(15, 0, 15, 3)], [10, 14]],
    ['added inside', [hunk(12, 0, 12, 3)], [10, 17]],
    ['replaced exactly', [hunk(10, 5, 10, 8)], [10, 17]],
    ['its first lines edited along with those above', [hunk(8, 4, 8, 4)], [10, 14]],
    ['its last lines edited along with those below', [hunk(13, 4, 13, 4)], [10, 14]],
    ['its first lines deleted', [hunk(8, 4, 8, 0)], [8, 10]],
    ['its last lines deleted', [hunk(13, 4, 13, 0)], [10, 12]],
    ['deleted', [hunk(10, 5, 10, 0)], null],
    ['deleted along with more', [hunk(5, 20, 5, 0)], null],
    ['part of something rewritten much shorter', [hunk(5, 20, 5, 7)], [10, 11]]
  ]
  for (const [name, hunks, expected] of cases) assert.deepEqual(moveRange([10, 14], hunks), expected, name)
})
