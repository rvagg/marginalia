// Comment anchors that follow their line across diff re-renders. A comment
// is placed the way `patch` places a hunk: the line plus its context.

const CONTEXT = 3
const MAX_FUZZ = 2

/**
 * Capture the anchor for `line` on one side of a file's diff.
 * @param {Map<number, string>} lines line number to text for one side of
 *   one file; a missing number marks a gap between hunks
 * @param {number} line
 * @returns {Anchor | null} null when `line` isn't shown
 */
export function createAnchor(lines, line) {
  const text = lines.get(line)
  if (text === undefined) return null
  return { line, text, before: neighbours(lines, line, -1), after: neighbours(lines, line, 1) }
}

/**
 * Find an anchor's line in a re-rendered diff. As in `git apply`, the line
 * and its context must match exactly, and the match nearest the old line
 * wins. Failing that, as in GNU patch, fuzz 1 then 2 ignore that many
 * outermost context lines on each side, always keeping the nearest one.
 * Context the diff doesn't show isn't compared: a hunk shows only part of
 * a file, so a line at a hunk's edge has fewer visible neighbours.
 * Last, beyond patch, fuzz 3 accepts the line beside either of its nearest
 * neighbours, so a line inserted directly above or below doesn't detach it.
 * A side with no context at a hunk's edge counts as a neighbour match when
 * the candidate is at a hunk's edge too.
 * An exact match can win over the true line at fuzz 3 when unseen context
 * lets a duplicate at a distant hunk's edge pass; this needs the line and
 * its visible context duplicated, which is rare enough to accept.
 * @param {Anchor} anchor
 * @param {Map<number, string>} lines as for createAnchor
 * @returns {{ line: number, offset: number, fuzz: number } | null} null when
 *   no placement matches, so the line was changed or left the diff
 */
export function locateAnchor(anchor, lines) {
  const candidates = [...lines.keys()]
    .filter((n) => lines.get(n) === anchor.text)
    .sort((a, b) => Math.abs(a - anchor.line) - Math.abs(b - anchor.line) || a - b)

  for (let fuzz = 0; fuzz <= MAX_FUZZ; fuzz++) {
    const before = trim(anchor.before, fuzz)
    const after = trim(anchor.after, fuzz)
    const line = candidates.find((n) => matches(lines, n, before, -1) && matches(lines, n, after, 1))
    if (line !== undefined) return { line, offset: line - anchor.line, fuzz }
  }

  const line = candidates.find((n) =>
    nearestMatches(lines, n - 1, anchor.before) || nearestMatches(lines, n + 1, anchor.after))
  if (line !== undefined) return { line, offset: line - anchor.line, fuzz: MAX_FUZZ + 1 }
  return null
}

function neighbours(lines, line, step) {
  const found = []
  for (let n = line + step; found.length < CONTEXT && lines.has(n); n += step) {
    found.push(lines.get(n))
  }
  return found
}

function nearestMatches(lines, line, context) {
  return context.length > 0 ? lines.get(line) === context[0] : !lines.has(line)
}

function trim(context, fuzz) {
  return context.slice(0, Math.max(Math.min(1, context.length), context.length - fuzz))
}

function matches(lines, line, context, step) {
  for (let i = 0; i < context.length; i++) {
    const text = lines.get(line + step * (i + 1))
    if (text === undefined) return true
    if (text !== context[i]) return false
  }
  return true
}
