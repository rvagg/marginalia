import { locateAnchor } from './anchor.js'

// Reveals a diff's hidden lines by rewriting the diff itself: a revealed line
// becomes ordinary context, so whatever reads the drawn diff treats it as any
// other line. Line numbers here are the new file's; an unchanged line's old
// number follows from the hunks around it.
//
// A file's last line, when no newline ends it, carries git's marker after a
// line break, as it does in a diff.

// GitHub's numbers: lines per step, and the largest gap that opens in one.
const STEP = 21
const SMALL_GAP = 20
// Expanding everything shows a whole file up to this many lines, and past it
// only this much context around each hunk.
const WHOLE_FILE_LINES = 5000
const WIDE_CONTEXT = 40
// Lines of context the server asks git for, and that a comment's lines get.
const CONTEXT = 3
// The loosest match that places a comment on a hidden line: its line and both
// neighbours. One neighbour, as locateAnchor allows, is too common in a whole file.
const MAX_HIDDEN_FUZZ = 2
const NO_NEWLINE = '\\ No newline at end of file'

/** The lines of a file's text. */
export function fileLines(text) {
  if (text === '') return []
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  else lines.push(lines.pop() + '\n' + NO_NEWLINE)
  return lines
}

/**
 * A file as its diff shows it with nothing hidden, deleted lines included.
 * Without a diff that fits `lines`, every line is context.
 * @param {string | null} diff the file's diff, if it has one
 * @param {string[]} lines the file's new version, from fileLines
 * @returns {FileRows}
 */
export function fileRows(diff, lines) {
  const rows = allRows(diff, lines).rows.map(({ row, oldLine, newLine, at }) => ({
    name: isNew(row) ? `R${newLine}` : `L${oldLine}`,
    left: isOld(row) ? oldLine : null,
    right: isNew(row) ? newLine : null,
    at,
    // As the page shows it and anchors record it.
    text: row.slice(1).replace(/\r?(\n.*)?$/, '')
  }))
  const texts = (side) => new Map(rows.filter((row) => row[side] !== null).map((row) => [row[side], row.text]))
  return { rows, left: texts('left'), right: texts('right') }
}

/**
 * The rows of a comment's line or range, or null when any of them changed.
 * @param {CommentTarget} target
 * @param {FileRows} file
 */
export function findRows({ start, code, ...end }, file) {
  const find = ({ side, anchor }) => {
    const found = locateAnchor(anchor, file[side])
    return found && found.fuzz <= MAX_HIDDEN_FUZZ ? file.rows.findIndex((row) => row[side] === found.line) : -1
  }
  const last = find(end)
  const first = start ? find(start) : last
  if (first === -1 || first > last) return null
  const rows = file.rows.slice(first, last + 1)
  return start && code !== undefined && textOf(rows) !== code ? null : rows
}

/** The text of a range of rows, as a comment on them records it. */
export function textOf(rows) {
  return rows.map(({ text }) => text).join('\n')
}

/** The blob ID of the file's new version, or null when the diff names none. */
export function newBlobId(diff) {
  return splitHead(diff)[0].match(/^index [0-9a-f]+\.\.([0-9a-f]+)/m)?.[1] ?? null
}

/**
 * Whether the new side of every hunk is what `lines` holds there. A textconv
 * filter makes git diff something other than the file's content.
 */
export function fitsDiff(diff, lines) {
  return parse(diff).hunks.every((hunk) =>
    hunk.rows.filter(isNew).every((row, i) => row.slice(1) === lines[hunk.newStart - 1 + i]))
}

/**
 * The runs of lines a file's diff leaves out.
 * @param {string} diff one file's diff
 * @param {number | null} total the file's line count, when known
 * @returns {Gap[]} `hunk` is the index of the hunk below the gap, one past the
 *   last for the gap that ends the file. Without `total` that gap's `to` is
 *   null, and it may turn out empty. `steps` are the directions GitHub offers
 *   to open the gap in, top to bottom.
 */
export function hiddenGaps(diff, total = null) {
  const { hunks } = parse(diff)
  const gaps = []
  let from = 1
  for (const [i, hunk] of hunks.entries()) {
    const to = hunk.newStart - 1
    const steps = i === 0 ? ['up'] : to - from < SMALL_GAP ? ['all'] : ['down', 'up']
    if (from <= to) gaps.push({ hunk: i, from, to, steps })
    from = newEnd(hunk) + 1
  }
  const more = hunks.length > 0 && (total === null ? !reachesEnd(hunks.at(-1)) : from <= total)
  if (more) gaps.push({ hunk: hunks.length, from, to: total, steps: ['down'] })
  return gaps
}

/** The range one step reveals: `down` from the gap's top, `up` from its bottom. */
export function stepRange({ from, to }, step) {
  if (step === 'all') return [from, to]
  if (step === 'up') return [Math.max(from, to - STEP + 1), to]
  return [from, Math.min(from + STEP - 1, to ?? Infinity)]
}

/** The ranges that expanding a whole file reveals. */
export function wholeFileRanges(diff, total) {
  if (total <= WHOLE_FILE_LINES) return [[1, total]]
  return parse(diff).hunks.map((hunk) => [hunk.newStart - WIDE_CONTEXT, newEnd(hunk) + WIDE_CONTEXT])
}

/**
 * The ranges that show the comments whose lines a file's diff hides, with
 * context around each as GitHub gives it. A comment on a line or a range that
 * changed gets none.
 * @param {string} diff
 * @param {string[]} lines the file's new version, from fileLines
 * @param {CommentTarget[]} targets
 */
export function commentRanges(diff, lines, targets) {
  if (!targets.length) return []
  const gaps = hiddenGaps(diff, lines.length)
  const file = fileRows(diff, lines)
  return targets.flatMap((target) => {
    const rows = findRows(target, file)
    if (!rows) return []
    const [from, to] = [rows[0].at, rows.at(-1).at]
    return gaps.some((gap) => gap.from <= to && from <= gap.to) ? [[from - CONTEXT, to + CONTEXT]] : []
  })
}

/**
 * Rewrite one file's diff to show more of the file. Hunks that come to touch
 * become one. A hunk keeps its heading, which names what precedes it, only
 * while it starts where it did.
 * @param {string} diff
 * @param {string[]} lines the file's new version, from fileLines
 * @param {[number, number][]} ranges inclusive, in any order; they may overlap
 *   each other, the hunks and the ends of the file
 */
export function expandDiff(diff, lines, ranges) {
  const { head, hunks } = parse(diff)
  if (!hunks.length || !ranges.length) return diff
  const sorted = [...ranges].sort((a, b) => a[0] - b[0])
  const out = []
  const add = (hunk) => {
    const last = out.at(-1)
    if (last && newEnd(last) + 1 === hunk.newStart) last.rows = last.rows.concat(hunk.rows)
    else out.push({ ...hunk })
  }

  let next = 1
  const revealTo = (end, offset) => {
    for (const [from, to] of sorted) {
      const start = Math.max(from, next)
      const stop = Math.min(to, end)
      if (start > stop) continue
      add({ oldStart: start - offset, newStart: start, heading: '', rows: lines.slice(start - 1, stop).map((line) => ' ' + line) })
      next = stop + 1
    }
  }
  for (const hunk of hunks) {
    revealTo(hunk.newStart - 1, hunk.newStart - hunk.oldStart)
    add(hunk)
    next = newEnd(hunk) + 1
  }
  const last = hunks.at(-1)
  revealTo(lines.length, newEnd(last) - oldEnd(last))
  return head + out.map(format).join('')
}

/**
 * One hunk with only some lines of a file's new version, changes among them
 * included. Without a diff that fits `lines`, every line is context.
 * @param {string | null} diff the file's diff, if it has one
 * @param {string} file
 * @param {string[]} lines the file's new version, from fileLines
 * @param {[number, number]} range inclusive, within the file
 */
export function cutDiff(diff, file, lines, [from, to]) {
  const { head, rows } = allRows(diff, lines)
  const cut = rows.filter(({ at }) => from <= at && at <= to)
  return (head ?? `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n`) +
    format({ oldStart: cut[0].oldLine, newStart: cut[0].newLine, heading: '', rows: cut.map(({ row }) => row) })
}

// Every row of a file's diff, with nothing hidden: the number its line has, or
// the next would have, on each side, and as `at` the line of the new version it
// shows with. For a deleted line that's the one below, or the file's last.
function allRows(diff, lines) {
  const changed = Boolean(diff) && parse(diff).hunks.length > 0 && fitsDiff(diff, lines)
  const { head, hunks: [hunk] } = changed ? parse(expandDiff(diff, lines, [[1, lines.length]]))
    : { head: null, hunks: [{ oldStart: 1, newStart: 1, rows: lines.map((line) => ' ' + line) }] }
  let { oldStart: oldLine, newStart: newLine } = hunk
  const rows = hunk.rows.map((row) => {
    const numbered = { row, oldLine, newLine, at: Math.min(newLine, lines.length) }
    if (isOld(row)) oldLine++
    if (isNew(row)) newLine++
    return numbered
  })
  return { head, rows }
}

/**
 * Move ranges to the same lines after an edit. Lines above and below
 * everything that changed are exact; between separate edits a range can be
 * off by the lines they added or removed.
 */
export function moveRanges(ranges, before, after) {
  const shortest = Math.min(before.length, after.length)
  let above = 0
  while (above < shortest && before[above] === after[above]) above++
  let below = 0
  while (below < shortest - above && before.at(-1 - below) === after.at(-1 - below)) below++
  const move = (line) => {
    if (line <= above) return line
    if (line > before.length - below) return line + after.length - before.length
    return Math.min(line, after.length - below)
  }
  return ranges.map(([from, to]) => [move(from), move(to)])
}

// A hunk's starts are its first line's, even on a side with no lines, where
// git names the line before.
function parse(diff) {
  const [head, body] = splitHead(diff)
  if (!body) return { head, hunks: [] }
  const hunks = []
  const rows = body.split('\n')
  if (rows.at(-1) === '') rows.pop()
  for (const row of rows) {
    const hunk = hunks.at(-1)
    const header = row.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: ([^]*))?$/)
    if (header) {
      const first = (line, count) => Number(line) + (count === '0' ? 1 : 0)
      hunks.push({ oldStart: first(header[1], header[2]), newStart: first(header[3], header[4]), heading: header[5] ?? '', rows: [] })
    } else if (row.startsWith('\\')) {
      hunk.rows.push(hunk.rows.pop() + '\n' + row)
    } else {
      hunk.rows.push(row)
    }
  }
  return { head, hunks }
}

function splitHead(diff) {
  const start = diff.indexOf('\n@@ ') + 1
  return start ? [diff.slice(0, start), diff.slice(start)] : [diff, '']
}

function format({ oldStart, newStart, heading, rows }) {
  const side = (start, count) => `${count ? start : start - 1},${count}`
  const header = `@@ -${side(oldStart, rows.filter(isOld).length)} +${side(newStart, rows.filter(isNew).length)} @@`
  return [heading ? `${header} ${heading}` : header, ...rows, ''].join('\n')
}

function isOld(row) { return !row.startsWith('+') }
function isNew(row) { return !row.startsWith('-') }
function oldEnd(hunk) { return hunk.oldStart + hunk.rows.filter(isOld).length - 1 }
function newEnd(hunk) { return hunk.newStart + hunk.rows.filter(isNew).length - 1 }

// Git cuts a hunk's trailing context short only at the end of the file. With
// all of it present, just the missing newline tells.
function reachesEnd({ rows }) {
  return rows.at(-1).endsWith('\n' + NO_NEWLINE) || rows.slice(-CONTEXT).some((row) => !row.startsWith(' '))
}
