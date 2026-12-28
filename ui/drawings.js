// The agent's drawings: a tab for each beside the diff's own, and the frame it
// is shown in. The agent wrote what's in a frame, so its messages are only ever
// treated as data.

import { hangFrom } from './popover.js'

/**
 * @param {object} options
 * @param {HTMLElement} options.tabs names the views; hidden while the diff is the only one
 * @param {HTMLElement} options.diff
 * @param {HTMLElement} options.frames covers the diff while a drawing is on show
 * @param {HTMLElement} options.closedButton opens closedList; hidden while no drawing is closed
 * @param {HTMLElement} options.closedList
 * @param {{ diff: string, drawing: string, close: string }} options.icons
 * @param {(msg: object) => void} options.send
 * @param {(file: string, line: number | null) => void} options.openFile
 * @param {(ref: { file: string, from: number, to: number }, text: string) => string} options.drawCode
 *   turns some lines of a file into HTML
 * @param {(drawing: { id: string, code: object }, file: string, line: number) => void} options.comment
 *   starts a comment on a line of a drawing's code
 * @param {(file: string, text: string) => object[]} options.marksOn the comments on a file's
 *   lines: `line` and, unless it's still being written, the thread's `id` and its button's `html`
 * @param {(id: string) => void} options.showThread
 * @param {() => boolean} options.isWriting whether a new tab in front would interrupt the reviewer
 * @param {(id: string | null) => void} options.onShow called with the drawing now on show, or null for the diff
 */
export function createDrawings({ tabs, diff, frames, closedButton, closedList, icons, send, openFile, drawCode, comment, marksOn, showThread, isWriting, onShow }) {
  // id -> { id, title, html, code, version, tab, name, close, frame, incoming, scroll, landing }.
  // Only a drawing with a tab has a frame. incoming is the frame of a version
  // still being drawn, which then takes over from frame; landing is the line to
  // go to once it has.
  const drawings = new Map()
  let shown = null
  let files = []

  const diffName = nameButton(icons.diff, () => show(null))
  label(diffName, 'Diff')
  tabs.append(tab(diffName))
  closedButton.insertAdjacentHTML('afterbegin', icons.drawing)
  hangFrom(closedButton, closedList)

  function button(className, onClick) {
    const el = document.createElement('button')
    el.type = 'button'
    el.className = className
    el.addEventListener('click', onClick)
    return el
  }

  function nameButton(icon, onClick, className = 'mg-view-name') {
    const el = button(className, onClick)
    el.innerHTML = `${icon}<span></span>`
    return el
  }

  function label(name, title) {
    name.querySelector('span').textContent = title
  }

  function tab(...children) {
    const el = document.createElement('div')
    el.className = 'mg-view'
    el.append(...children)
    return el
  }

  function show(id) {
    shown = drawings.get(id)?.tab ? id : null
    // Covered, the diff keeps its layout but takes no focus or clicks.
    diff.inert = shown !== null
    diffName.ariaCurrent = shown === null ? 'page' : null
    for (const { id, tab, name, frame } of drawings.values()) {
      if (!tab) continue
      const current = id === shown
      frame?.classList.toggle('mg-shown', current)
      name.ariaCurrent = current ? 'page' : null
      if (!current) continue
      name.classList.remove('mg-unseen')
      tab.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    onShow(shown)
  }

  function addTab(drawing) {
    const { id } = drawing
    drawing.close = button('mg-icon-btn', () => {
      send({ type: 'close_drawing', id, closed: true })
      removeTab(drawing)
      const barGone = tabs.classList.contains('hidden')
      ;(barGone ? closedButton : diffName).focus()
    })
    drawing.close.innerHTML = icons.close
    drawing.name = nameButton(icons.drawing, () => show(id))
    drawing.tab = tab(drawing.name, drawing.close)
    tabs.append(drawing.tab)
    countTabs()
  }

  function removeTab(drawing) {
    for (const part of ['tab', 'frame', 'incoming']) {
      drawing[part]?.remove()
      drawing[part] = null
    }
    countTabs()
    if (drawing.id === shown) show(null)
  }

  // Hides the bar once every tab is closed, and lists those that are, to open again.
  function countTabs() {
    const all = [...drawings.values()]
    const closed = all.filter(({ tab }) => !tab)
    tabs.classList.toggle('hidden', closed.length === all.length)
    closedButton.classList.toggle('hidden', closed.length === 0)
    label(closedButton, closed.length)
    closedList.replaceChildren(...closed.map(({ id, title }) => {
      const row = nameButton(icons.drawing, () => {
        closedList.hidePopover()
        open(id)
      }, 'mg-picker-row')
      label(row, title)
      return row
    }))
    if (closed.length === 0) closedList.hidePopover()
  }

  function open(id) {
    const drawing = drawings.get(id)
    if (!drawing) return
    if (!drawing.tab) {
      send({ type: 'close_drawing', id, closed: false })
      update(drawing)
    }
    show(id)
  }

  function render(drawing) {
    drawing.incoming?.remove()
    const frame = document.createElement('iframe')
    frame.setAttribute('sandbox', 'allow-scripts')
    frame.title = drawing.title
    frame.src = '/drawing'
    frame.className = 'mg-incoming'
    drawing.incoming = frame
    frames.append(frame)
  }

  // Brings a drawing up to the server's version of it. Returns whether that
  // gave it a tab.
  function update({ closed, ...version }) {
    const drawing = drawings.get(version.id) ?? { scroll: 0 }
    const changed = drawing.version !== version.version
    Object.assign(drawing, version)
    drawings.set(drawing.id, drawing)
    if (closed) {
      if (drawing.tab) removeTab(drawing)
      else countTabs()
      return false
    }
    const added = !drawing.tab
    if (added) addTab(drawing)
    if (!added && !changed) return false
    label(drawing.name, drawing.title)
    drawing.close.title = drawing.close.ariaLabel = `Close ${drawing.title}`
    render(drawing)
    if (drawing.id !== shown) drawing.name.classList.add('mg-unseen')
    return added
  }

  // The rows for each data-code value.
  function codeOf({ code: { refs, files } }) {
    return Object.fromEntries(Object.entries(refs).map(([ref, lines]) => [ref, { ...lines, rows: drawCode(lines, files[lines.file]) }]))
  }

  const showsLine = ({ code }, file, line) =>
    Object.values(code.refs).some((ref) => ref.file === file && ref.from <= line && line <= ref.to)

  function marks({ code }) {
    return Object.entries(code.files).flatMap(([file, text]) => marksOn(file, text).map((mark) => ({ file, ...mark })))
  }

  const isDark = () => document.documentElement.dataset.theme === 'dark'

  function tellFrames(msg) {
    for (const { frame, incoming } of drawings.values()) {
      frame?.contentWindow.postMessage(msg, '*')
      incoming?.contentWindow.postMessage(msg, '*')
    }
  }

  new MutationObserver(() => tellFrames({ type: 'theme', dark: isDark() }))
    .observe(document.documentElement, { attributeFilter: ['data-theme'] })

  window.addEventListener('message', ({ source, data }) => {
    const drawing = [...drawings.values()].find(({ frame, incoming }) => source === frame?.contentWindow || source === incoming?.contentWindow)
    if (!drawing) return
    const incoming = source === drawing.incoming?.contentWindow
    switch (data?.type) {
      case 'ready':
        if (incoming) source.postMessage({ type: 'draw', html: drawing.html, code: codeOf(drawing), marks: marks(drawing), dark: isDark(), files, scroll: drawing.scroll }, '*')
        break
      case 'drawn':
        if (!incoming) break
        drawing.frame?.remove()
        drawing.frame = drawing.incoming
        drawing.incoming = null
        drawing.frame.className = drawing.id === shown ? 'mg-shown' : ''
        if (drawing.landing) drawing.frame.contentWindow.postMessage(drawing.landing, '*')
        drawing.landing = null
        send({ type: 'drawing_report', version: drawing.version, width: data.width, problems: data.problems })
        break
      case 'scroll':
        if (!incoming) drawing.scroll = Number(data.top) || 0
        break
      case 'open':
        show(null)
        openFile(data.file, data.line)
        break
      case 'comment':
        comment(drawing, data.file, data.line)
        break
      case 'thread':
        showThread(data.id)
        break
      case 'visit':
        if (/^(https?|mailto):/.test(data.url)) window.open(data.url, '_blank', 'noopener,noreferrer')
        break
    }
  })

  show(null)

  return {
    show,
    /** The drawing on show, or null for the diff. */
    shown: () => drawings.get(shown) ?? null,
    /** Shows a drawing whose tab may be closed. */
    open,
    /**
     * Shows a line in a drawing that has it, the one on show if it does.
     * @param {string} file
     * @param {(text: string) => number | null} find the line's number in the file as it was drawn
     */
    showLine(file, find) {
      const all = [...drawings.values()].sort((a, b) => (b.id === shown) - (a.id === shown))
      for (const drawing of all) {
        const line = Object.hasOwn(drawing.code.files, file) ? find(drawing.code.files[file]) : null
        if (line === null || !showsLine(drawing, file, line)) continue
        open(drawing.id)
        const landing = { type: 'land', file, line }
        if (drawing.incoming) drawing.landing = landing
        else drawing.frame.contentWindow.postMessage(landing, '*')
        return
      }
    },
    /** Marks the lines with comments, after a change to any. */
    markComments() {
      for (const drawing of drawings.values()) drawing.frame?.contentWindow.postMessage({ type: 'marks', marks: marks(drawing) }, '*')
    },
    /** Takes the agent's new or changed drawing, and opens a new one if asked, unless the reviewer is writing. */
    draw(drawing, open) {
      if (update(drawing) && open && !isWriting()) show(drawing.id)
    },
    /** Another page closed the drawing's tab, or opened it again. */
    setClosed(id, closed) {
      const drawing = drawings.get(id)
      if (drawing) update({ ...drawing, closed })
    },
    /** Matches the server's drawings, as on a new connection. */
    load(list) {
      const opening = drawings.size === 0
      for (const drawing of list) update(drawing)
      // A page that has just opened can't tell which the reviewer has seen.
      if (opening) for (const { name } of drawings.values()) name?.classList.remove('mg-unseen')
    },
    clear() {
      for (const drawing of drawings.values()) if (drawing.tab) removeTab(drawing)
      drawings.clear()
      countTabs()
    },
    /** The paths in the diff, which a drawing can link to. */
    setFiles(paths) {
      files = paths
      tellFrames({ type: 'files', files })
    }
  }
}
