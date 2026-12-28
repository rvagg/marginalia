// Picks the lines a new comment is on, in the diff and in a drawing's frame.

/** Adds a class to rows. Returns what takes it off. */
export function markCommenting(rows, className = 'mg-commenting') {
  for (const row of rows) row.classList.add(className)
  return () => { for (const row of rows) row.classList.remove(className) }
}

/**
 * The lines of code from one row to another, in either order, within one hunk:
 * as on GitHub, a range stops at a hunk boundary.
 */
export function rowsBetween(from, to) {
  if (!from || !to) return to ? [to] : []
  const forward = from.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING
  const rows = [from]
  for (let row = from; row !== to;) {
    row = forward ? row.nextElementSibling : row.previousElementSibling
    if (!row || row.classList.contains('d2h-info') || row.querySelector('td.d2h-info')) break
    if (row.querySelector('.d2h-code-linenumber')) rows.push(row)
  }
  return forward ? rows : rows.reverse()
}

/**
 * Follows a press on a line's number. Released on the same line it picks that
 * line, and dragged over more lines in the hunk, the range.
 * @param {PointerEvent} e
 * @param {HTMLElement} number the cell pressed on
 * @param {(rows: HTMLElement[]) => void} onPick
 */
export function pickLines(e, number, onPick) {
  if (e.button !== 0) return
  e.preventDefault()
  const startRow = number.closest('tr')
  const tbody = startRow.parentElement
  let rows = [startRow]
  let overRow = startRow
  // The range keeps its bar, and each end its +, until the comment box opens.
  const mark = () => {
    const unbar = markCommenting(rows)
    const unedge = markCommenting([rows[0], rows.at(-1)], 'mg-range-edge')
    return () => { unbar(); unedge() }
  }
  let unmark = mark()

  const move = (ev) => {
    // Back in a frame that didn't hear of a release outside it.
    if (!ev.buttons) return end(ev)
    const row = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('tr')
    if (!row || row === overRow || row.parentElement !== tbody || !row.querySelector('.d2h-code-linenumber')) return
    overRow = row
    unmark()
    rows = rowsBetween(startRow, row)
    unmark = mark()
  }
  // A touch scroll cancels the drag, and a re-render mid-drag discards it.
  const end = (ev) => {
    document.removeEventListener('pointermove', move)
    document.removeEventListener('pointerup', end)
    document.removeEventListener('pointercancel', end)
    unmark()
    if (ev.type !== 'pointercancel' && rows.every(row => row.isConnected)) onPick(rows)
  }
  // Captured, a release outside the window still ends the drag.
  number.setPointerCapture?.(e.pointerId)
  document.addEventListener('pointermove', move)
  document.addEventListener('pointerup', end)
  document.addEventListener('pointercancel', end)
}
