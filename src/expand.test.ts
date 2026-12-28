import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createAnchor } from '../ui/anchor.js'
import { commentRanges, cutDiff, expandDiff, fileLines, fileRows, findRows, fitsDiff, hiddenGaps, moveRanges, newBlobId, stepRange, wholeFileRanges, type CommentTarget, type LineRange } from '../ui/expand.js'

const dir = mkdtempSync(join(tmpdir(), 'marginalia-expand-'))
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

// Git's own diff of two texts, with as much context as asked.
function gitDiff(before: string, now: string, context = 3): string {
  writeFileSync(join(dir, 'a'), before)
  writeFileSync(join(dir, 'b'), now)
  try {
    execFileSync('git', ['-c', 'core.autocrlf=false', 'diff', '--no-index', '--full-index', `--unified=${context}`, '--inter-hunk-context=0', 'a', 'b'], { cwd: dir, stdio: 'pipe' })
  } catch (err) {
    // --no-index exits 1 when the files differ.
    return (err as { stdout: Buffer }).stdout.toString()
  }
  throw new Error('the texts are the same')
}

const numbered = (count: number) => Array.from({ length: count }, (_, i) => `line ${i + 1}`)
const text = (lines: string[], eol = '\n') => lines.map(line => line + eol).join('')

function edit(lines: string[], ...at: number[]): string[] {
  return lines.map((line, i) => at.includes(i + 1) ? line + ' edited' : line)
}

const headers = (diff: string) => diff.split('\n').filter(line => line.startsWith('@@'))
// Git names what precedes a hunk; an expanded one starts elsewhere.
const withoutHeadings = (diff: string) => diff.replace(/^(@@ .+? @@).*$/gm, '$1')

test('a fully expanded diff is the one git makes with unlimited context', () => {
  const before = numbered(120)
  const inserted = edit(before, 90).toSpliced(40, 0, 'new 1', 'new 2', 'new 3')
  const cases: Record<string, [string, string]> = {
    'edits, an insertion and a deletion': [text(before), text(inserted.toSpliced(70, 2))],
    'edits at both ends': [text(before), text(edit(before, 1, 120))],
    'no final newline': [text(before).slice(0, -1), text(edit(before, 60)).slice(0, -1)],
    'a final newline added': [text(before).slice(0, -1), text(edit(before, 60))],
    'CRLF line ends': [text(before, '\r\n'), text(edit(before, 60), '\r\n')],
    'lines that look like diff syntax': [text(['@@ -1 +1 @@', '-- a', '\\ x', ...before]), text(['@@ -1 +1 @@', '-- a', '\\ x', ...edit(before, 60)])]
  }
  for (const [name, [old, now]] of Object.entries(cases)) {
    const lines = fileLines(now)
    const diff = gitDiff(old, now)
    assert.ok(fitsDiff(diff, lines), name)
    const expanded = expandDiff(diff, lines, [[1, lines.length]])
    assert.equal(withoutHeadings(expanded), withoutHeadings(gitDiff(old, now, 1000)), name)
    assert.deepEqual(hiddenGaps(expanded, lines.length), [], name)
  }
})

test('gaps offer the steps GitHub offers', () => {
  const before = numbered(200)
  // Three context lines each side leave 20 lines hidden, then 21.
  const diff = gitDiff(text(before), text(edit(before, 50, 77, 105)))
  assert.deepEqual(hiddenGaps(diff), [
    { hunk: 0, from: 1, to: 46, steps: ['up'] },
    { hunk: 1, from: 54, to: 73, steps: ['all'] },
    { hunk: 2, from: 81, to: 101, steps: ['down', 'up'] },
    { hunk: 3, from: 109, to: null, steps: ['down'] }
  ])
  assert.deepEqual(hiddenGaps(diff, 200).at(-1), { hunk: 3, from: 109, to: 200, steps: ['down'] })
  assert.deepEqual(hiddenGaps(diff, 108).length, 3)
})

test('a file shown to its end has no gap there', () => {
  const before = numbered(50)
  const atEnd = (old: string, now: string) => !hiddenGaps(gitDiff(old, now)).some(gap => gap.to === null)
  assert.ok(atEnd(text(before), text(edit(before, 48))))
  assert.ok(atEnd(text(before), text(before.slice(0, -1))))
  assert.ok(atEnd(text(before).slice(0, -1), text(edit(before, 47)).slice(0, -1)))
  assert.ok(!atEnd(text(before), text(edit(before, 46))))
  assert.deepEqual(hiddenGaps(gitDiff('', text(before))), [])
  assert.deepEqual(hiddenGaps(gitDiff(text(before), '')), [])
  assert.deepEqual(hiddenGaps('diff --git a/x b/x\nold mode 100644\nnew mode 100755\n'), [])
})

test('a step opens 21 lines, less where the gap or the file ends', () => {
  const gap = { hunk: 1, from: 100, to: 200, steps: [] }
  assert.deepEqual(stepRange(gap, 'down'), [100, 120])
  assert.deepEqual(stepRange(gap, 'up'), [180, 200])
  assert.deepEqual(stepRange({ ...gap, to: 110 }, 'down'), [100, 110])
  assert.deepEqual(stepRange({ ...gap, to: 110 }, 'up'), [100, 110])
  assert.deepEqual(stepRange({ ...gap, to: 110 }, 'all'), [100, 110])
  assert.deepEqual(stepRange({ ...gap, to: null }, 'down'), [100, 120])
})

test('partly opened gaps keep their hunks apart, with old lines numbered from the hunk above', () => {
  const before = numbered(200)
  const now = edit(before, 150).toSpliced(50, 0, 'new')
  const lines = fileLines(text(now))
  const diff = gitDiff(text(before), text(now))
  assert.deepEqual(headers(diff), ['@@ -48,6 +48,7 @@ line 47', '@@ -147,7 +148,7 @@ line 146'])

  // Down from the first hunk and up from the second; only an unmoved start keeps its heading.
  assert.deepEqual(headers(expandDiff(diff, lines, [[55, 75]])), ['@@ -48,27 +48,28 @@ line 47', '@@ -147,7 +148,7 @@ line 146'])
  assert.deepEqual(headers(expandDiff(diff, lines, [[127, 147]])), ['@@ -48,6 +48,7 @@ line 47', '@@ -126,28 +127,28 @@'])

  // Lines touching neither hunk make one of their own, which opens like any other.
  const island = expandDiff(diff, lines, [[100, 106]])
  assert.deepEqual(headers(island), ['@@ -48,6 +48,7 @@ line 47', '@@ -99,7 +100,7 @@', '@@ -147,7 +148,7 @@ line 146'])
  assert.match(island, /\n line 99\n line 100\n/)
  assert.deepEqual(hiddenGaps(island, 201).map(({ from, to }) => [from, to]), [[1, 47], [55, 99], [107, 147], [155, 201]])

  // Ranges can overlap each other, the hunks and the ends of the file.
  const closed = expandDiff(diff, lines, [[120, 500], [50, 130], [-5, 3]])
  assert.deepEqual(headers(closed), ['@@ -1,3 +1,3 @@', '@@ -48,153 +48,154 @@ line 47'])
  assert.equal(expandDiff(diff, lines, []), diff)
})

test('expanding a whole file shows a long one only around its hunks', () => {
  const before = numbered(5001)
  const diff = gitDiff(text(before), text(edit(before, 1000, 3000)))
  assert.deepEqual(wholeFileRanges(diff, 5000), [[1, 5000]])
  assert.deepEqual(wholeFileRanges(diff, 5001), [[957, 1043], [2957, 3043]])
})

// A comment as the page anchors it, on one line or from a first to a last.
function comment(lines: string[], from: number, to = from) {
  const shown = new Map(lines.map((line, i) => [i + 1, line]))
  const point = (line: number) => ({ side: 'right' as const, anchor: createAnchor(shown, line)! })
  return from === to ? point(to) : { ...point(to), start: point(from), code: lines.slice(from - 1, to).join('\n') }
}

test('a comment on a hidden line gets three lines each side', () => {
  const before = numbered(200)
  const now = edit(before, 40, 150)
  const diff = gitDiff(text(before), text(now))
  const ranges = (...targets: Array<ReturnType<typeof comment>>) => commentRanges(diff, fileLines(text(now)), targets)

  // As GitHub does it, the island stays apart from the hunk with one line still hidden.
  assert.deepEqual(ranges(comment(now, 48)), [[45, 51]])
  assert.deepEqual(headers(expandDiff(diff, fileLines(text(now)), ranges(comment(now, 48)))).map(h => h.slice(0, 17)),
    ['@@ -37,7 +37,7 @@', '@@ -45,7 +45,7 @@', '@@ -147,7 +147,7 '])
  assert.deepEqual(ranges(comment(now, 80, 90), comment(now, 200)), [[77, 93], [197, 203]])
  // The diff shows these already, whole; a range reaching out of a hunk is not.
  assert.deepEqual(ranges(comment(now, 40), comment(now, 43), comment(now, 38, 42)), [])
  assert.deepEqual(ranges(comment(now, 42, 50)), [[39, 53]])
  assert.deepEqual(ranges(), [])
})

test('a comment on a hidden line is found after edits elsewhere, not after its own line changes', () => {
  const before = numbered(200)
  const at80 = comment(before, 80)
  const range = comment(before, 80, 90)
  const rangesIn = (now: string[], ...targets: Array<ReturnType<typeof comment>>) =>
    commentRanges(gitDiff(text(before), text(now)), fileLines(text(now)), targets)

  assert.deepEqual(rangesIn(before.toSpliced(10, 0, 'x', 'y'), at80, range), [[79, 85], [79, 95]])
  assert.deepEqual(rangesIn(edit(before, 80), at80), [])
  assert.deepEqual(rangesIn(edit(before, 85), range), [])
  // Its line gone, a hidden look-alike with one neighbour in common isn't it.
  const twice = before.with(149, 'line 79').with(150, 'line 80')
  assert.deepEqual(commentRanges(gitDiff(text(twice), text(edit(twice, 80))), fileLines(text(edit(twice, 80))), [comment(twice, 80)]), [])

  // The page shows neither carriage returns nor git's end-of-file marker.
  const crlf = fileLines(text(edit(before, 10), '\r\n').slice(0, -2))
  const diff = gitDiff(text(before, '\r\n').slice(0, -2), text(edit(before, 10), '\r\n').slice(0, -2))
  assert.deepEqual(commentRanges(diff, crlf, [comment(before, 100), comment(before, 200)]), [[97, 103], [197, 203]])
})

test('a commented range with a deletion inside is found', () => {
  const before = numbered(200)
  const now = before.toSpliced(99, 1)
  const target = { ...comment(now, 80, 110), code: before.slice(79, 111).join('\n') }
  const ranges = (target: CommentTarget) => commentRanges(gitDiff(text(before), text(now)), fileLines(text(now)), [target])
  assert.deepEqual(ranges(target), [[77, 113]])

  // Or at an end: the deleted line itself is never hidden, but the range reaches lines that are.
  const deleted = { side: 'left' as const, anchor: comment(before, 100).anchor }
  assert.deepEqual(ranges(deleted), [])
  assert.deepEqual(ranges({ ...deleted, start: comment(now, 80), code: before.slice(79, 100).join('\n') }), [[77, 103]])
  assert.deepEqual(ranges({ ...comment(now, 110), start: deleted, code: before.slice(99, 111).join('\n') }), [[97, 113]])
})

test('a file has its deleted lines among its own, and comments are found on both', () => {
  const before = numbered(60)
  const now = edit(before, 10).toSpliced(39, 1).toSpliced(20, 0, 'new').slice(0, -1)
  const file = fileRows(gitDiff(text(before), text(now)), fileLines(text(now)))
  const names = (rows: typeof file.rows | null) => rows?.map(({ name }) => name)
  assert.equal(file.rows.map(({ name, text }) => (name.startsWith('L') ? '-' : ' ') + text).join('\n') + '\n',
    gitDiff(text(before), text(now), 1000).split(/^@@.*\n/m)[1]?.replaceAll(/^\+/gm, ' '))
  assert.deepEqual([...file.left.values()], before)
  assert.deepEqual([...file.right.values()], now)
  assert.deepEqual(file.rows.filter(({ right }) => right === null).map(({ name, at }) => [name, at]), [['L10', 10], ['L40', 41], ['L60', 59]])

  const deleted = { side: 'left' as const, anchor: comment(before, 40).anchor }
  assert.deepEqual(names(findRows(deleted, file)), ['L40'])
  const range = { ...comment(now, 41), start: { side: 'right' as const, anchor: comment(now, 40).anchor }, code: 'line 39\nline 40\nline 41' }
  assert.deepEqual(names(findRows(range, file)), ['R40', 'L40', 'R41'])
  assert.equal(findRows({ ...range, code: 'line 39\nline 41' }, file), null)
  assert.equal(findRows({ ...comment(now, 40), start: comment(now, 41) }, file), null)

  // Once the line is back, it's an ordinary one.
  assert.deepEqual(names(findRows(deleted, fileRows(gitDiff(text(before), text(edit(before, 10))), fileLines(text(edit(before, 10)))))), ['R40'])
  assert.deepEqual(names(findRows(deleted, fileRows(null, fileLines(text(now))))), undefined)
})

test('ranges follow their lines through an edit', () => {
  const before = numbered(100)
  const move = (after: string[], ...ranges: LineRange[]) => moveRanges(ranges, before, after)
  assert.deepEqual(move(before.toSpliced(50, 0, 'x', 'y'), [10, 20], [60, 70]), [[10, 20], [62, 72]])
  assert.deepEqual(move(before.toSpliced(50, 5), [10, 20], [60, 70]), [[10, 20], [55, 65]])
  // An edit inside a range leaves its ends on their lines.
  assert.deepEqual(move(before.toSpliced(50, 0, 'x'), [40, 60]), [[40, 61]])
  assert.deepEqual(move(edit(before, 50), [40, 60]), [[40, 60]])
  assert.deepEqual(move(before, [40, 60]), [[40, 60]])
})

test('content the hunks were not made from is refused', () => {
  const before = numbered(60)
  const now = edit(before, 30)
  const diff = gitDiff(text(before), text(now))
  assert.ok(fitsDiff(diff, fileLines(text(now))))
  assert.ok(!fitsDiff(diff, fileLines(text(before))))
  assert.ok(!fitsDiff(diff, []))
  assert.match(newBlobId(diff) ?? '', /^[0-9a-f]{40}$/)
  assert.equal(newBlobId('diff --git a/x b/y\nsimilarity index 100%\nrename from x\nrename to y\n'), null)
})

test('a cut keeps the changes among the lines asked for, and no others', () => {
  const before = numbered(60)
  const now = edit(before, 10, 30).toSpliced(39, 1)
  const lines = fileLines(text(now))
  const diff = gitDiff(text(before), text(now))
  const rows = (cut: string) => cut.split('\n').slice(cut.split('\n').findIndex(line => line.startsWith('@@')), -1)

  assert.deepEqual(rows(cutDiff(diff, 'a', lines, [29, 31])),
    ['@@ -29,3 +29,3 @@', ' line 29', '-line 30', '+line 30 edited', ' line 31'])
  assert.deepEqual(rows(cutDiff(diff, 'a', lines, [50, 51])), ['@@ -51,2 +50,2 @@', ' line 51', ' line 52'])
  // Line 40 is gone: it shows with the line below it, not the one above.
  assert.deepEqual(rows(cutDiff(diff, 'a', lines, [40, 40])), ['@@ -40,2 +40,1 @@', '-line 40', ' line 41'])
  assert.deepEqual(rows(cutDiff(diff, 'a', lines, [39, 39])), ['@@ -39,1 +39,1 @@', ' line 39'])

  const shorter = before.slice(0, 58)
  assert.deepEqual(rows(cutDiff(gitDiff(text(before), text(shorter)), 'a', fileLines(text(shorter)), [58, 58])),
    ['@@ -58,3 +58,1 @@', ' line 58', '-line 59', '-line 60'])

  // Without a diff, or with one the file has moved on from, every line is context.
  for (const other of [null, diff]) {
    const text = other ? edit(now, 11) : now
    assert.deepEqual(rows(cutDiff(other, 'a', text, [9, 11])), ['@@ -9,3 +9,3 @@', ' line 9', ' line 10 edited', ` ${text[10]}`])
  }
})
