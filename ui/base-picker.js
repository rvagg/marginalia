// The popover that picks what to review against. The server does the searching,
// so a repository can have any number of branches.

import { hangFrom } from './popover.js'

const HEAD = { ref: 'HEAD', label: 'uncommitted changes' }
const ICON_CHECK = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z"/></svg>'

/**
 * @param {object} options
 * @param {HTMLElement} options.popover
 * @param {HTMLElement} options.button what opens it, and where it hangs from
 * @param {(query: string) => Promise<object>} options.search finds bases, as /api/bases returns them
 * @param {(base: string) => void} options.choose asks for a base, empty for HEAD; show or fail follows
 */
export function createBasePicker({ popover, button, search, choose }) {
  const filter = popover.querySelector('input')
  const list = popover.querySelector('[role="listbox"]')
  const note = popover.querySelector('.mg-picker-note')
  const tabs = [...popover.querySelectorAll('[role="tab"]')]

  let tab = 'branches'
  let current = HEAD.ref
  let chosen = null
  let error = null
  let results = null
  let searching = null
  let active = 0
  // Counts the folders it has picked for, to tell what was begun for an earlier one.
  let subject = 0

  const query = () => filter.value.trim()

  // One search runs at a time, and the last is always for the text in the box.
  function refresh() {
    searching ??= searchUntilCurrent().finally(() => { searching = null })
    return searching
  }

  async function searchUntilCurrent() {
    let of
    do {
      of = subject
      const searched = query()
      const found = await search(searched).catch(() => null)
      if (of !== subject) continue
      results = found && { query: searched, ...found }
      if (!found) error = "Can't search: the server didn't answer."
      active = 0
      render()
    } while (of !== subject || (results && results.query !== query()))
  }

  // The query itself comes first when it names a commit, so Enter takes what was typed.
  function rows() {
    if (!results) return []
    const isHead = results.query ? results.query.toUpperCase() === HEAD.ref : tab === 'branches'
    const first = isHead ? HEAD : results.exact
    const { matches } = results[tab]
    return first ? [first, ...matches.filter(({ ref }) => ref !== first.ref)] : matches
  }

  function render() {
    for (const el of tabs) {
      const selected = el.dataset.tab === tab
      el.classList.toggle('selected', selected)
      el.setAttribute('aria-selected', selected)
      const found = results?.query && results[el.dataset.tab]
      el.querySelector('.mg-counter').textContent = found ? found.matches.length + (found.more ? '+' : '') : ''
    }
    const shown = rows()
    list.replaceChildren(...shown.map(option))
    list.dataset.tab = tab
    list.classList.toggle('mg-busy', chosen !== null)
    note.classList.toggle('mg-picker-error', error !== null)
    note.textContent = error ??
      (chosen !== null ? `Loading the diff against ${chosen}...`
        : !results ? ''
          : !shown.length ? 'Nothing to show'
            : results[tab].more ? `The newest ${results[tab].matches.length}. Type to find others.` : '')
    setActive(active)
  }

  function option({ ref, label }, i) {
    const row = document.createElement('li')
    row.id = `base-option-${i}`
    row.className = 'mg-picker-row'
    row.setAttribute('role', 'option')
    row.setAttribute('aria-selected', ref === current)
    row.title = label ? `${ref}: ${label}` : ref
    const check = document.createElement('span')
    check.className = 'mg-picker-check'
    if (ref === current) check.innerHTML = ICON_CHECK
    row.append(check, marked('mg-picker-ref', ref))
    if (label) row.append(marked('mg-picker-label', label))
    return row
  }

  // Text with the part that matched in bold.
  function marked(className, text) {
    const el = document.createElement('span')
    el.className = className
    const at = results.query ? text.toLowerCase().indexOf(results.query.toLowerCase()) : -1
    if (at < 0) {
      el.textContent = text
    } else {
      const match = document.createElement('b')
      match.textContent = text.slice(at, at + results.query.length)
      el.append(text.slice(0, at), match, text.slice(at + results.query.length))
    }
    return el
  }

  function setActive(i) {
    active = i
    for (const [j, row] of [...list.children].entries()) row.classList.toggle('active', j === i)
    const row = list.children[i]
    row?.scrollIntoView({ block: 'nearest' })
    if (row) filter.setAttribute('aria-activedescendant', row.id)
    else filter.removeAttribute('aria-activedescendant')
  }

  function pick(row) {
    if (!row) return
    if (row.ref === current) return popover.hidePopover()
    chosen = row.ref
    error = null
    render()
    choose(row.ref === HEAD.ref ? '' : row.ref)
  }

  popover.addEventListener('beforetoggle', (e) => {
    if (e.newState !== 'open') return
    filter.value = ''
    tab = 'branches'
    results = error = null
    render()
    void refresh()
  })
  hangFrom(button, popover)
  filter.addEventListener('input', () => {
    error = null
    void refresh()
  })
  filter.addEventListener('keydown', async (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (step) {
      e.preventDefault()
      const count = list.children.length
      if (count) setActive((active + step + count) % count)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      // The rows may still be those of an earlier query.
      const of = subject
      if (results?.query !== query()) await refresh()
      if (of === subject) pick(rows()[active])
    }
  })
  // Keeps the focus, and so the keyboard, in the filter.
  popover.addEventListener('mousedown', (e) => { if (e.target !== filter) e.preventDefault() })
  list.addEventListener('click', (e) => {
    const row = e.target.closest('.mg-picker-row')
    if (row) pick(rows()[[...list.children].indexOf(row)])
  })
  for (const el of tabs) {
    el.addEventListener('click', () => {
      tab = el.dataset.tab
      active = 0
      render()
      filter.focus()
    })
  }

  return {
    /** The page shows another folder's diff, against `base`. What was chosen for the last is no longer waited for. */
    restart(base) {
      subject++
      chosen = null
      current = base ?? HEAD.ref
      popover.hidePopover()
    },
    /** The page shows the diff against `base`, null for HEAD. */
    show(base) {
      current = base ?? HEAD.ref
      if (chosen !== current) return
      chosen = null
      popover.hidePopover()
    },
    /** The base last chosen can't be used. A failure of an earlier choice is ignored. */
    fail(reason, base = chosen) {
      if (chosen === null || (base ?? HEAD.ref) !== chosen) return
      chosen = null
      popover.showPopover()
      error = reason
      render()
    }
  }
}
