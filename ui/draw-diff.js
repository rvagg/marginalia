// Draws diffs as GitHub does, for the review and for the code in a drawing.

import { cutDiff, fileLines } from './expand.js'

export function drawDiff(container, diffText) {
  // eslint-disable-next-line no-undef
  const diff2htmlUi = new Diff2HtmlUI(container, diffText, {
    outputFormat: 'line-by-line',
    drawFileList: false,
    matching: 'lines',
    renderNothingWhenEmpty: false,
    highlight: true
  })
  diff2htmlUi.draw()
  groupChangeRuns(container)
}

// Line matching pairs deletions with additions and emits each pair in turn;
// GitHub lists a run's deletions before its additions, so reorder to match.
function groupChangeRuns(container) {
  const kind = (row) => row.querySelector('td.d2h-del:not(.d2h-code-linenumber)') ? 'del'
    : row.querySelector('td.d2h-ins:not(.d2h-code-linenumber)') ? 'ins' : null
  for (const tbody of container.querySelectorAll('.d2h-diff-tbody')) {
    let run = []
    const flush = (before) => {
      const ordered = [...run.filter(([k]) => k === 'del'), ...run.filter(([k]) => k === 'ins')]
      if (ordered.some(([, row], i) => row !== run[i][1])) {
        for (const [, row] of ordered) tbody.insertBefore(row, before)
      }
      run = []
    }
    for (const row of [...tbody.children]) {
      const k = kind(row)
      if (k) run.push([k, row])
      else if (run.length) flush(row)
    }
    if (run.length) flush(null)
  }
}

/** The lines a drawing asks for, as rows that look as they do in the diff. */
export function drawCode({ file, text }, range, changes) {
  const holder = document.createElement('div')
  drawDiff(holder, cutDiff(changes, file, fileLines(text), range))
  const table = holder.querySelector('.d2h-diff-table')
  table.querySelector('tr:has(.d2h-info)').remove()
  return table.outerHTML
}

/** Each file's part of a diff. */
export function splitFiles(diffText) {
  return diffText.split(/(?=^diff --git )/m).filter(chunk => chunk.startsWith('diff --git '))
}

/** The side and number of the line that a comment on this row would be on. */
export function parseLineInfo(lineNumEl) {
  const text = lineNumEl.textContent.trim()
  const nums = text.split(/\s+/).filter(Boolean)
  if (nums.length === 0) return null

  const row = lineNumEl.closest('tr')
  if (!row) return null
  const side = row.querySelector('.d2h-del') !== null ? 'left' : 'right'
  const line = parseInt(side === 'right' && nums.length > 1 ? nums[1] : nums[0], 10)
  return isNaN(line) ? null : { line, side }
}

/**
 * A row among the diff's own, for a comment: a gutter cell that keeps its
 * line's tint, as GitHub does, and a cell for the card.
 */
export function commentRow(className) {
  const tr = document.createElement('tr')
  tr.className = 'mg-comment-row ' + className
  const gutter = document.createElement('td')
  gutter.className = 'mg-row-gutter'
  const cell = document.createElement('td')
  tr.append(gutter, cell)
  return { tr, gutter, cell }
}

export function tintGutter(gutter, row) {
  const kind = row?.querySelector('td.d2h-code-linenumber.d2h-del') ? 'del'
    : row?.querySelector('td.d2h-code-linenumber.d2h-ins') ? 'ins' : null
  gutter.className = 'mg-row-gutter' + (kind ? ' mg-row-gutter-' + kind : '')
}
