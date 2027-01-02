import { escapeHtml } from './dom.js'
import { compareTreePaths } from './file-order.js'
import { ICON_ADDED, ICON_CHEVRON, ICON_DIR, ICON_DIR_OPEN, ICON_DISCUSSION, ICON_FILE, ICON_MODIFIED, ICON_REMOVED, ICON_RENAMED, ICON_SEARCH, ICON_SIDEBAR, ICON_SIDEBAR_CLOSE } from './icons.js'
import { TREE_BESIDE } from './panels.js'

const STATUSES = {
  added: [ICON_ADDED, 'Added'],
  deleted: [ICON_REMOVED, 'Deleted'],
  moved: [ICON_RENAMED, 'Renamed'],
  changed: [ICON_MODIFIED, 'Modified']
}

// Builds the file tree GitHub shows beside a diff: directories before files,
// and a directory holding only one directory merged with it ("src/lib").
export function buildTree(paths) {
  const root = { type: 'dir', name: '', path: '', children: [] }
  for (const path of [...paths].sort(compareTreePaths)) {
    const parts = path.split('/')
    let dir = root
    for (let i = 0; i < parts.length - 1; i++) {
      const dirPath = parts.slice(0, i + 1).join('/')
      let next = dir.children.find(c => c.type === 'dir' && c.path === dirPath)
      if (!next) {
        next = { type: 'dir', name: parts[i], path: dirPath, children: [] }
        dir.children.push(next)
      }
      dir = next
    }
    dir.children.push({ type: 'file', name: parts.at(-1), path })
  }
  root.children = root.children.map(compact)
  return root.children
}

/**
 * What a key does in the tree, as on GitHub.
 * @param {Element[]} rows the rows on show
 * @param {Element} row the one with focus
 * @param {string} key
 * @returns {'press' | Element | null | undefined} 'press' to open or close a
 *   directory or go to a file, else the row to move to, null when there's none
 *   that way; undefined for a key the tree doesn't use
 */
export function treeKey(rows, row, key) {
  const at = rows.indexOf(row)
  switch (key) {
    case 'Enter':
    case ' ': return 'press'
    case 'ArrowUp': return rows[at - 1] ?? null
    case 'ArrowDown': return rows[at + 1] ?? null
    case 'Home': return rows[0]
    case 'End': return rows.at(-1)
    case 'ArrowRight':
      if (row.ariaExpanded === 'false') return 'press'
      return row.ariaExpanded === 'true' ? rows[at + 1] : null
    case 'ArrowLeft':
      if (row.ariaExpanded === 'true') return 'press'
      return rows.slice(0, at).findLast((above) => Number(above.ariaLevel) < Number(row.ariaLevel)) ?? null
  }
}

function compact(node) {
  if (node.type === 'file') return node
  while (node.children.length === 1 && node.children[0].type === 'dir') {
    const only = node.children[0]
    node = { ...only, name: `${node.name}/${only.name}` }
  }
  return { ...node, children: node.children.map(compact) }
}

/**
 * The tree beside the diff, which goes to a file and marks the one in view.
 * @param {object} options
 * @param {HTMLElement} options.panel
 * @param {HTMLElement} options.toggle shows the panel or hides it
 * @param {() => { path: string, oldPath: string, status: string }[]} options.files those in the diff, in its order
 * @param {() => Map<string, number>} options.countThreads how many unresolved threads each path has
 * @param {(path: string) => void} options.goTo
 * @param {() => void} options.layOut fits the page's panels together, after this one shows or hides
 */
export function createFileTree({ panel, toggle, files, countThreads, goTo, layOut }) {
  const list = panel.querySelector('[role="tree"]')
  const filter = panel.querySelector('input')
  const wideLayout = window.matchMedia(`(min-width: ${TREE_BESIDE}px)`)
  // What was typed in the filter and which directories were closed, by folder.
  const states = new Map()
  let state = { query: '', collapsed: new Set() }
  let activeFile = null

  const allRows = () => [...list.querySelectorAll('.mg-tree-row')]

  function render() {
    const all = files()
    panel.querySelector('.mg-counter').textContent = all.length
    const byPath = new Map(all.map((file) => [file.path, file]))
    if (!byPath.has(activeFile)) activeFile = all[0]?.path ?? null
    const query = state.query.trim().toLowerCase()
    const shown = query ? [...byPath.keys()].filter(path => path.toLowerCase().includes(query)) : byPath.keys()
    const counts = countThreads()

    const rows = []
    const walk = (nodes, depth) => {
      for (const node of nodes) {
        // A filter shows every match, whatever was collapsed.
        const open = node.type === 'dir' && (Boolean(query) || !state.collapsed.has(node.path))
        const row = node.type === 'dir' ? dirRow(node, open) : fileRow(node, byPath.get(node.path), counts.get(node.path))
        row.setAttribute('role', 'treeitem')
        row.setAttribute('aria-level', depth + 1)
        row.tabIndex = -1
        row.style.setProperty('--depth', depth)
        rows.push(row)
        if (open) walk(node.children, depth + 1)
      }
    }
    walk(buildTree(shown), 0)
    if (!rows.length && all.length) {
      const empty = document.createElement('li')
      empty.className = 'mg-tree-empty'
      empty.textContent = 'No files match'
      rows.push(empty)
    }
    // Keyboard focus stays on its row, or its place when the row has gone.
    const focused = document.activeElement
    const place = allRows().indexOf(focused)
    list.replaceChildren(...rows)
    if (place !== -1) {
      const now = allRows()
      const row = now.find(row => row.dataset.path === focused.dataset.path) ?? now[place] ?? now.at(-1)
      row?.focus({ preventScroll: true })
    }
    setTabStop()
  }

  function dirRow({ name, path }, open) {
    const li = document.createElement('li')
    li.className = 'mg-tree-row mg-tree-dir'
    li.setAttribute('aria-expanded', String(open))
    li.title = path
    // A deleted file can share its path with a new directory.
    li.dataset.path = path + '/'
    li.innerHTML = `<span class="mg-tree-chevron">${ICON_CHEVRON}</span>` +
      `<span class="mg-tree-icon">${open ? ICON_DIR_OPEN : ICON_DIR}</span><span class="mg-tree-name">${escapeHtml(name)}</span>`
    li.addEventListener('click', () => {
      if (state.query.trim()) return
      if (state.collapsed.has(path)) state.collapsed.delete(path)
      else state.collapsed.add(path)
      render()
    })
    return li
  }

  function fileRow({ name, path }, { oldPath, status }, count) {
    const [icon, label] = STATUSES[status]
    const li = document.createElement('li')
    li.className = 'mg-tree-row mg-tree-file' + (path === activeFile ? ' active' : '')
    li.setAttribute('aria-selected', String(path === activeFile))
    li.title = oldPath !== path ? `${oldPath} \u2192 ${path}` : path
    li.dataset.path = path
    li.innerHTML = `<span class="mg-tree-icon">${ICON_FILE}</span><span class="mg-tree-name">${escapeHtml(name)}</span>` +
      (count ? `<span class="mg-tree-comments" title="${count} unresolved conversation${count === 1 ? '' : 's'}">${ICON_DISCUSSION}${count}</span>` : '') +
      `<span class="mg-tree-status mg-tree-${status}" title="${label}">${icon}</span>`
    li.addEventListener('click', () => {
      goTo(path)
      if (!wideLayout.matches) setOpen(false)
    })
    return li
  }

  // Tab stops at one row of the tree: the focused one, else the active file's.
  function setTabStop() {
    const rows = allRows()
    const stop = rows.find(row => row === document.activeElement) ?? rows.find(row => row.dataset.path === activeFile) ?? rows[0]
    for (const row of rows) row.tabIndex = row === stop ? 0 : -1
  }

  function setOpen(open, remember = false) {
    if (!open && panel.contains(document.activeElement)) toggle.focus()
    panel.classList.toggle('hidden', !open)
    toggle.setAttribute('aria-pressed', String(open))
    toggle.innerHTML = open ? ICON_SIDEBAR_CLOSE : ICON_SIDEBAR
    toggle.title = open ? 'Hide file tree' : 'Show file tree'
    layOut()
    if (remember && wideLayout.matches) localStorage.setItem('marginalia-tree', open ? '1' : '0')
  }

  panel.querySelector('.mg-filter-icon').innerHTML = ICON_SEARCH
  list.addEventListener('focusin', setTabStop)
  list.addEventListener('focusout', setTabStop)
  list.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const row = document.activeElement
    const to = treeKey(allRows(), row, e.key)
    if (to === undefined) return
    e.preventDefault()
    if (to === 'press') row.click()
    else to?.focus()
  })
  toggle.addEventListener('click', () => setOpen(panel.classList.contains('hidden'), true))
  const search = () => {
    state.query = filter.value
    render()
  }
  filter.addEventListener('input', search)
  filter.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { filter.value = ''; search() }
  })
  // Wide, the tree shows unless hidden there before; narrow, it starts closed.
  const openOnWide = () => wideLayout.matches && localStorage.getItem('marginalia-tree') !== '0'
  wideLayout.addEventListener('change', () => setOpen(openOnWide()))
  setOpen(openOnWide())

  return {
    render,
    /** Shows the files of a folder, filtered and closed as they were left there. */
    show(folder) {
      state = states.get(folder) ?? { query: '', collapsed: new Set() }
      states.set(folder, state)
      filter.value = state.query
      render()
    },
    /** Marks the file that is in view. */
    setActive(path) {
      if (path === activeFile) return
      activeFile = path
      for (const row of list.querySelectorAll('.mg-tree-file')) {
        const active = row.dataset.path === path
        row.classList.toggle('active', active)
        row.setAttribute('aria-selected', String(active))
        if (active) row.scrollIntoView({ block: 'nearest' })
      }
      setTabStop()
    }
  }
}
