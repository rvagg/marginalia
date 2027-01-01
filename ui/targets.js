// What a comment is on, in words. A target names a line by its side and anchor,
// and the first of a range with `start`; `code` is then the range's text. One on
// code that edits don't change has the `commit` or the `keptAt` it was read at.

import { escapeHtml } from './dom.js'
import { keptTime } from './drawings.js'

/** Whether a comment is on a commit's code or a kept copy, which edits don't change. */
export function isFixed(target) {
  return Boolean(target?.commit || target?.keptAt)
}

// A commit's code has only one side.
export function lineLabel(target) {
  const label = (t) => (target.commit ? '' : t.side === 'left' ? 'L' : 'R') + t.anchor.line
  return target.start ? `lines <strong>${label(target.start)}</strong> to <strong>${label(target)}</strong>` : `line <strong>${label(target)}</strong>`
}

export function plainLineLabel(target) {
  return lineLabel(target).replace(/<\/?strong>/g, '')
}

export function lineName(target) {
  if (!target) return 'File'
  const { start, anchor, commit, keptAt } = target
  const lines = start ? `Lines ${start.anchor.line} to ${anchor.line}` : `Line ${anchor.line}`
  return lines + (commit ? ` at ${commit.slice(0, 7)}` : keptAt ? ` as of ${keptTime(keptAt)}` : '')
}

/** The commented code, for where there is no diff around it. */
export function codeQuote({ start, code, anchor }) {
  const quoted = start ? escapeHtml(code ?? '') : `<span>${anchor.line}</span>${escapeHtml(anchor.text)}`
  return `<pre class="mg-thread-code">${quoted}</pre>`
}
