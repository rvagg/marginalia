// The popover that adds another worktree of the same repository to the review,
// as a tab of its own.

import { nameButton } from './dom.js'
import { ICON_BRANCH, ICON_PLUS } from './icons.js'
import { hangFrom } from './popover.js'
import { folderNames } from './worktrees.js'

const RECOUNT_MS = 3000

/**
 * @param {object} options
 * @param {HTMLElement} options.popover
 * @param {HTMLElement} options.button what opens it, and where it hangs from
 * @param {() => Promise<Record<string, number | null>>} options.countChanges gets how many files are changed in each folder
 * @param {(dir: string) => void} options.add asks for a worktree; `take` or `fail` follows
 */
export function createWorktreePicker({ popover, button, countChanges, add }) {
  const list = popover.querySelector('.mg-worktrees')
  const note = popover.querySelector('.mg-picker-note')
  // Those that can be added: { dir, path, branch }.
  let worktrees = []
  // The row of each, by folder.
  const rows = new Map()
  let changes = {}
  // The count under way or last made, or null while the list is closed.
  let latest = null
  let recount
  // The folder being added, and whether the list has been open since it was picked.
  let adding = null
  let waiting = false
  // Why the last couldn't be added.
  let error = null

  // A row stays in place while it's offered, as one that's replaced while it's pressed gets no click.
  function render() {
    const names = folderNames(worktrees.map(({ dir }) => dir))
    for (const [dir, row] of rows) {
      if (names.has(dir)) continue
      row.remove()
      rows.delete(dir)
    }
    for (const [i, { dir, path, branch }] of worktrees.entries()) {
      if (!rows.has(dir)) rows.set(dir, createRow(dir))
      const row = rows.get(dir)
      row.title = path
      const [name, label] = row.querySelectorAll('span')
      name.textContent = names.get(dir)
      label.textContent = branch ?? 'no branch'
      if (list.children[i] !== row) list.insertBefore(row, list.children[i] ?? null)
    }
    renderChanges()
    list.classList.toggle('mg-busy', adding !== null)
    note.classList.toggle('mg-picker-error', error !== null)
    note.textContent = error ?? (adding === null ? '' : `Adding ${names.get(adding) ?? adding}...`)
  }

  function renderChanges() {
    for (const [dir, row] of rows) row.querySelector('.mg-worktree-changes').textContent = describe(changes[dir])
  }

  function createRow(dir) {
    const row = nameButton('mg-picker-row', '', () => pick(dir))
    row.querySelector('span').className = 'mg-picker-ref'
    row.insertAdjacentHTML('beforeend', `${ICON_BRANCH}<span class="mg-picker-label"></span><span class="mg-worktree-changes"></span>`)
    return row
  }

  function pick(dir) {
    if (adding !== null) return
    adding = dir
    waiting = true
    error = null
    render()
    add(dir)
  }

  /** Counts now, and every few seconds for as long as the list is open. */
  async function count() {
    clearTimeout(recount)
    const asked = countChanges()
    latest = asked
    const counted = await asked.catch(() => changes)
    if (asked !== latest) return
    changes = counted
    renderChanges()
    recount = setTimeout(count, RECOUNT_MS)
  }

  button.innerHTML = ICON_PLUS
  hangFrom(button, popover)
  popover.addEventListener('beforetoggle', (e) => {
    if (e.newState === 'open') {
      error = null
      changes = {}
      render()
      void count()
    } else {
      waiting = false
      latest = null
      clearTimeout(recount)
    }
  })

  return {
    /** Takes the worktrees that can be added. */
    offer(others) {
      worktrees = others
      if (others.length === 0) popover.hidePopover()
      if (latest === null) return
      render()
      void count()
    },
    /** A folder was added. Returns whether the reviewer is here waiting for it. */
    take(dir) {
      if (dir !== adding) return false
      adding = null
      const waited = waiting
      if (waited) popover.hidePopover()
      return waited
    },
    /** The worktree being added can't be. */
    fail(reason, dir = adding) {
      if (adding === null || dir !== adding) return
      adding = null
      popover.showPopover()
      error = reason
      render()
    }
  }
}

function describe(count) {
  if (count === undefined || count === null) return ''
  return count === 0 ? 'no changes' : `${count} changed`
}
