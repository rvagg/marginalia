import { readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { CommandTimeout, run, withTempDir } from './commands.js'
import type { DiffResult } from './diff.js'
import { findCommit } from './refs.js'
import { createAnchor, type Anchor } from '../ui/anchor.js'
import { fileLines, fileRows, textOf, type FileRow, type FileRows } from '../ui/expand.js'
import { filePaths } from '../ui/file-paths.js'

/** As much of a file as the page opens in the diff. */
const MAX_LINES = 5000
const MAX_BYTES = 2 * 1024 * 1024
/** The data-ref that keeps the working tree's code as it is when drawn. */
const NOW = 'now'
const NOT_IN_PROJECT = 'the path must be a file in the project'

/** A first and last line, inclusive. */
export type Range = [from: number, to: number]

/** The lines one data-code element shows. */
export interface Excerpt {
  /** Names its text in `sources`. */
  source: string
  range: Range
  /** The lines its data-mark names. */
  marks: Range[]
  /** Set when it runs to the end of the file, however long that becomes. */
  toEnd?: true
  /** Set when its lines have left the project. It shows them as they were drawn. */
  gone?: true
}

/** A version of a file that a drawing shows. The page needs all its text to match it to the diff. */
export interface CodeSource {
  file: string
  text: string
  /** Whether it follows the working tree. */
  live: boolean
  /** The commit it's from, and the data-ref that named it. */
  commit?: string
  ref?: string
  /** When it was read, if data-ref asked to keep it as it was then. */
  keptAt?: number
  /** The file's part of the diff when it was kept, or null if it had none. */
  changes?: string | null
  /** The commit that diff started from, which has the lines it deleted. */
  from?: string
}

/** The project's code that a drawing shows. */
export interface DrawingCode {
  /** By the element's attributes, as `excerptKey` joins them. */
  excerpts: Record<string, Excerpt>
  sources: Record<string, CodeSource>
}

/** Names an excerpt by its element's attributes. The page's ui/drawing.js makes the same key. */
export function excerptKey(code: string, ref: string | null = null, mark: string | null = null): string {
  return JSON.stringify([code, ref, mark])
}

/**
 * Read the code that a drawing's data-code attributes name, each a path in the
 * project with an optional line or range: `src/a.ts`, `src/a.ts:12`,
 * `src/a.ts:12-30`, or `src/a.ts:12-` for the rest of the file. A range may run
 * past the end. It's the working tree's code, unless a data-ref beside it names
 * a commit, or is "now" to keep the code as it is. What an earlier version of
 * the drawing kept, given as `kept`, stays as it was.
 * Rejects with the reason, for the agent, when a value can't be shown.
 */
export async function readCode(projectDir: string, html: string, kept: DrawingCode['sources'] = {}): Promise<DrawingCode> {
  const code: DrawingCode = { excerpts: {}, sources: {} }
  let bytes = 0
  // Only inside a tag: a drawing may also mention data-code in its text.
  for (const [tag] of html.matchAll(/<[a-z](?:[^<>"']|"[^"]*"|'[^']*')*>/gi)) {
    const value = attribute(tag, 'data-code')
    if (value === null) continue
    const ref = attribute(tag, 'data-ref')
    const mark = attribute(tag, 'data-mark')
    const key = excerptKey(value, ref, mark)
    if (code.excerpts[key]) continue
    const fail = (why: string) => new Error(`data-code="${value}"${ref ? ` data-ref="${ref}"` : ''}: ${why}`)

    const [, path = '', first, last] = /^(.*?)(?::(\d+)(?:-(\d*))?)?$/.exec(value) ?? []
    const file = projectPath(projectDir, path)
    if (file === null) throw fail(NOT_IN_PROJECT)
    const commit = ref && ref !== NOW ? await findCommit(projectDir, ref).catch((err: Error) => { throw fail(err.message) }) : undefined
    if (commit === null) throw fail(`git finds no commit "${ref}"`)

    const source = ref ? `${file}@${commit ?? NOW}` : file
    if (!code.sources[source]) {
      const earlier = ref === NOW ? kept[source] : undefined
      const text = earlier?.text ?? await readText(projectDir, file, commit).catch((err: Error) => { throw fail(err.message) })
      bytes += Buffer.byteLength(text)
      if (bytes > MAX_BYTES) throw fail(`the files shown come to over ${MAX_BYTES / 1024 / 1024} MB`)
      code.sources[source] = earlier ?? { file, text, live: !ref, ...(ref && (commit ? { commit, ref } : { keptAt: Date.now() })) }
    }

    const total = countLines(code.sources[source].text)
    const toEnd = first === undefined || last === ''
    const from = first === undefined ? 1 : Number(first)
    const to = toEnd ? total : Math.min(total, last ? Number(last) : from)
    if (from > total) throw fail(`the file has ${total} lines`)
    if (from < 1 || to < from) throw fail('lines count from 1, first to last')
    if (to - from >= MAX_LINES) throw fail(`that's ${to - from + 1} lines; show up to ${MAX_LINES}`)
    code.excerpts[key] = { source, range: [from, to], marks: parseMarks(mark), ...(toEnd && { toEnd }) }
  }
  return code
}

/**
 * Bring a drawing's code up to date with the working tree, given the code as it
 * was drawn. An excerpt keeps to its code, whatever its line numbers become.
 */
export async function followCode(projectDir: string, drawn: DrawingCode): Promise<DrawingCode> {
  const code: DrawingCode = { excerpts: { ...drawn.excerpts }, sources: { ...drawn.sources } }
  for (const [name, source] of Object.entries(drawn.sources)) {
    if (!source.live) continue
    const text = await readText(projectDir, source.file).catch(() => null)
    if (text === source.text) continue
    const hunks = text === null ? null : await compare(source.text, text)
    if (text === null) delete code.sources[name]
    else code.sources[name] = { ...source, text }

    for (const [key, excerpt] of Object.entries(drawn.excerpts)) {
      if (excerpt.source !== name) continue
      const moved = text !== null && hunks && moveExcerpt(excerpt, hunks, countLines(text))
      if (moved) {
        code.excerpts[key] = moved
      } else {
        const kept = `${name}@drawn`
        code.sources[kept] = { ...source, live: false }
        code.excerpts[key] = { ...excerpt, source: kept, gone: true }
      }
    }
  }
  return code
}

/** Give each copy that was just kept its file's part of the diff, so it keeps its colours too. */
export function keepChanges({ sources }: DrawingCode, { diff, from }: DiffResult): void {
  const copies = Object.values(sources).filter(({ keptAt, changes }) => keptAt && changes === undefined)
  if (!copies.length) return
  const changes = new Map(fileDiffs(diff).map(({ to, part }) => [to, part]))
  for (const copy of copies) Object.assign(copy, { changes: changes.get(copy.file) ?? null, from })
}

/** A line or a range by number, in the terms the reviewer's own comments reach the agent in. */
export interface Lines {
  file: string
  /** The line or, for a range, its last. */
  line: number
  /** Left for a deleted line, by its old number. */
  side?: 'left' | 'right'
  start_line?: number
  start_side?: 'left' | 'right'
}

/** A line of a file as a comment keeps it. */
export interface LinePoint {
  side: 'left' | 'right'
  anchor: Anchor
}

/** A comment's line or, for a range, its last line, its first and the text of them all. */
export interface LineTarget extends LinePoint {
  start?: LinePoint
  code?: string
}

/** Where a thread goes. */
export interface ThreadPlace extends LineTarget {
  file: string
}

/**
 * Anchor a comment to its lines as the page does, for a thread the agent starts.
 * `diff` is the review's. Rejects with the reason, for the agent, when it can't
 * go there.
 */
export async function anchorLines(projectDir: string, diff: string, lines: Lines): Promise<ThreadPlace & { inDiff: boolean }> {
  const { line, side = 'right', start_line = line, start_side = side } = lines
  const path = projectPath(projectDir, lines.file)
  if (path === null) throw new Error(NOT_IN_PROJECT)
  const { from, to, part } = changeTo(fileDiffs(diff), path) ?? { from: path, to: path, part: null }
  const text = await readText(projectDir, to).catch((err: Error) => {
    // A file that was deleted, or emptied, still has its deleted lines.
    if (part && side === 'left') return ''
    throw err
  })
  const file = fileRows(part, fileLines(text))
  const find = (side: 'left' | 'right', line: number) => {
    const at = file.rows.findIndex(row => row[side] === line && (side === 'right' || row.right === null))
    if (at !== -1) return at
    throw new Error(side === 'right'
      ? `${to} has ${file.right.size} lines`
      : `the diff doesn't delete line ${line} of ${from}. For any other line, give its number in the file now, with side "right"`)
  }
  const [first, last] = [find(start_side, start_line), find(side, line)]
  if (first > last) throw new Error('the range has to start above its last line')
  return {
    file: side === 'left' ? from : to,
    ...targetOf(file, file.rows.slice(first, last + 1)),
    inDiff: part !== null
  }
}

/** Anchor a comment to some rows of a file. */
export function targetOf(file: FileRows, rows: FileRow[]): LineTarget {
  const point = (row: FileRow): LinePoint => {
    const side = row.right === null ? 'left' : 'right'
    return { side, anchor: createAnchor(file[side], row[side]!)! }
  }
  return { ...point(rows.at(-1)!), ...(rows.length > 1 && { start: point(rows[0]!), code: textOf(rows) }) }
}

/** A file's part of a diff, with its paths before and after. */
export interface FileDiff {
  from: string
  to: string
  part: string
}

export function fileDiffs(diff: string): FileDiff[] {
  return diff ? diff.split(/^(?=diff --git )/m).map(part => ({ ...filePaths(part), part })) : []
}

/** What a diff changes in a file, given either of its paths. */
export function changeTo(changes: FileDiff[], path: string): FileDiff | undefined {
  return changes.find(({ to }) => to === path) ?? changes.find(({ from }) => from === path)
}

/** Lines that differ between two texts: where each side's start, and how many there are. */
export interface Hunk {
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
}

/**
 * Where a range of the old text is in the new. Lines that replaced part of it
 * belong to it, and lines added directly above or below don't. Null when it was
 * deleted.
 */
export function moveRange([from, to]: Range, hunks: Hunk[]): Range | null {
  // The last hunk to start by a line, and whether the line is one it changed.
  const hunkAt = (line: number) => {
    const hunk = hunks.findLast(({ oldStart }) => oldStart <= line) ?? { oldStart: 1, oldCount: 0, newStart: 1, newCount: 0 }
    return { ...hunk, inside: line < hunk.oldStart + hunk.oldCount, oldEnd: hunk.oldStart + hunk.oldCount - 1, newEnd: hunk.newStart + hunk.newCount - 1 }
  }
  const top = hunkAt(from)
  const bottom = hunkAt(to)
  const start = top.inside ? Math.min(top.newStart + from - top.oldStart, top.newEnd + 1) : from + top.newEnd - top.oldEnd
  const end = bottom.inside ? Math.max(bottom.newEnd - (bottom.oldEnd - to), bottom.newStart - 1) : to + bottom.newEnd - bottom.oldEnd
  if (start <= end) return [start, end]
  // Part of something longer that was rewritten shorter: as much, from the same place.
  if (!top.newCount) return null
  const first = Math.min(start, top.newEnd)
  return [first, Math.min(first + to - from, top.newEnd)]
}

function moveExcerpt(excerpt: Excerpt, hunks: Hunk[], total: number): Excerpt | null {
  const wholeFile = excerpt.toEnd && excerpt.range[0] === 1
  const moved = wholeFile ? excerpt.range : moveRange(excerpt.range, hunks)
  if (!moved) return null
  const [from] = moved
  const to = Math.min(excerpt.toEnd ? total : moved[1], from + MAX_LINES - 1)
  return { ...excerpt, range: [from, to], marks: excerpt.marks.flatMap(mark => { const at = moveRange(mark, hunks); return at ? [at] : [] }) }
}

/** A path from the project's root, as the diff has it, or null for one outside. */
function projectPath(projectDir: string, path: string): string | null {
  const file = relative(projectDir, resolve(projectDir, path)).replaceAll('\\', '/')
  return !file || file.startsWith('../') || isAbsolute(file) ? null : file
}

async function readText(projectDir: string, file: string, commit?: string): Promise<string> {
  const text = commit === undefined
    ? await readFile(resolve(projectDir, file), 'utf-8')
      .catch((err: NodeJS.ErrnoException) => { throw new Error(`can't read it (${err.code})`) })
    : await run('git', ['cat-file', 'blob', `${commit}:${file}`], { cwd: projectDir, maxBuffer: MAX_BYTES })
      .then(({ stdout }) => stdout, (err: NodeJS.ErrnoException) => {
        if (err instanceof CommandTimeout) throw err
        throw new Error(err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? `it's over ${MAX_BYTES / 1024 / 1024} MB` : `there's no such file in commit ${commit.slice(0, 7)}`)
      })
  if (text.includes('\0')) throw new Error("it isn't a text file")
  if (text === '') throw new Error('the file is empty')
  return text
}

async function compare(before: string, after: string): Promise<Hunk[]> {
  return withTempDir(async (dir) => {
    await Promise.all([writeFile(join(dir, 'before'), before), writeFile(join(dir, 'after'), after)])
    // Indenting code again leaves it where it is.
    const args = ['diff', '--no-index', '--no-ext-diff', '--no-color', '--text', '--ignore-all-space', '--unified=0', '--inter-hunk-context=0', 'before', 'after']
    const { stdout } = await run('git', args, { cwd: dir, maxBuffer: 64 * 1024 * 1024 })
      // Exit code 1 only means that they differ.
      .catch((err: Error & { code?: unknown, stdout: string }) => { if (err.code === 1) return err; throw err })
    return stdout.split('\n').flatMap(line => {
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
      if (!hunk) return []
      const [oldLine, oldCount, newLine, newCount] = [hunk[1], hunk[2] ?? 1, hunk[3], hunk[4] ?? 1].map(Number) as [number, number, number, number]
      // On a side with no lines, git names the line before.
      return [{ oldStart: oldCount ? oldLine : oldLine + 1, oldCount, newStart: newCount ? newLine : newLine + 1, newCount }]
    })
  })
}

function countLines(text: string): number {
  return text.replace(/\n$/, '').split('\n').length
}

/** Lines and ranges such as 349 or 349-352,360. */
function parseMarks(marks: string | null): Range[] {
  return [...(marks ?? '').matchAll(/(\d+)(?:-(\d+))?/g)].map(([, from, to]) => [Number(from), Number(to ?? from)])
}

/** An attribute's value as the browser reads it, which is how the page looks code up. */
function attribute(tag: string, name: string): string | null {
  const found = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'<>=]+))`, 'i').exec(tag)
  const value = found && (found[1] ?? found[2] ?? found[3] ?? '')
  return value && value.replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
}
