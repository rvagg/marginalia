// The agent's drawings: a tab for each beside the diffs' own, and the frame it
// is shown in. The agent wrote what's in a frame, so its messages are only ever
// treated as data.

import { nameButton } from './dom.js'
import { ICON_DRAWING } from './icons.js'
import { hangFrom } from './popover.js'

/** What tells a kept copy of a file from another: the time it was kept. */
export function keptTime(keptAt) {
  return new Date(keptAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/**
 * A thread, or the box for a new one, to show under a line of code. The page
 * keeps the card itself. A frame shows a copy, and passes back what the
 * reviewer presses and types there.
 * @typedef {object} TabComment
 * @property {string} id
 * @property {[first: string, last: string] | null} lines the names of its first and last
 *   rows, as in ui/expand.js; null for a box whose line has changed, which goes above the code
 * @property {HTMLElement | null} card null while the thread is only a bubble
 * @property {string} [bubble] the bubble's HTML
 * @property {number} [block] for a box, the piece of code it was opened in
 */

/**
 * @param {object} options
 * @param {ReturnType<typeof import('./views.js').createViews>} options.views
 * @param {HTMLElement} options.frames covers the diffs while a drawing is on show
 * @param {HTMLElement} options.closedButton opens closedList; hidden while no drawing is closed
 * @param {HTMLElement} options.closedList
 * @param {(msg: object) => void} options.send
 * @param {(dir: string, file: string, line: number | null) => void} options.openFile
 * @param {(source: { dir: string, file: string, text: string, live: boolean, changes?: string | null }) => string | null} options.changesIn
 *   the file's part of the diff, for a copy as it was when kept; null if it has none
 * @param {(source: object, range: [number, number], changes: string | null) => string} options.drawCode
 *   turns some lines of a file into HTML
 * @param {(drawing: { id: string, code: object }, source: object, lines: [first: string, last: string], block: number) => string | null} options.comment
 *   opens a box on lines of a drawing's code, or finds the one already open, and
 *   returns its id; `block` counts the pieces of code before the one clicked on
 * @param {(drawing: { id: string }, source: object) => TabComment[]} options.commentsOn the comments on a source's lines
 * @param {(id: string) => void} options.toggleThread opens or closes a thread that is minimized to a bubble
 * @param {(drawing: { dir: string }) => boolean} options.wouldInterrupt whether a new tab in front would interrupt the reviewer
 * @param {() => void} options.onScroll called when a drawing has scrolled
 */
export function createDrawings({ views, frames, closedButton, closedList, send, openFile, changesIn, drawCode, comment, commentsOn, toggleThread, wouldInterrupt, onScroll }) {
  // id -> { id, dir, title, html, code, version, hasTab, frame, incoming, scroll, landing, drawn, writing }.
  // Only a drawing with a tab has a frame. incoming is the frame of a version
  // still being drawn, which then takes over from frame; landing is the line to
  // go to once it has. drawn holds its code's rows, to draw only what changes,
  // and writing the id of the comment the reviewer is typing in, if any.
  const drawings = new Map()
  // The code and the comments each frame has.
  const framed = new WeakMap()
  // The folders with a diff that the page has yet to draw, though their drawings' code goes with it.
  const waiting = new Set()
  // A folder -> the paths in its diff.
  const files = new Map()

  closedButton.insertAdjacentHTML('afterbegin', ICON_DRAWING)
  hangFrom(closedButton, closedList)

  function addTab(drawing) {
    const { id } = drawing
    drawing.hasTab = true
    views.add(id, {
      icon: ICON_DRAWING,
      onSwitch: (shown) => drawing.frame?.classList.toggle('mg-shown', shown),
      onClose() {
        send({ type: 'close_drawing', id, closed: true })
        removeTab(drawing, views.lastDiff())
        if (!views.focus()) closedButton.focus()
      }
    })
    listClosed()
  }

  // Unless the reviewer closed it, they stay in its folder.
  function removeTab(drawing, next = drawing.dir) {
    drawing.writing = null
    for (const part of ['frame', 'incoming']) {
      drawing[part]?.remove()
      drawing[part] = null
    }
    drawing.hasTab = false
    listClosed()
    views.remove(drawing.id, next)
  }

  function listClosed() {
    const closed = [...drawings.values()].filter(({ hasTab }) => !hasTab)
    closedButton.classList.toggle('hidden', closed.length === 0)
    closedButton.querySelector('span').textContent = closed.length
    closedList.replaceChildren(...closed.map(({ id, title }) => {
      const row = nameButton('mg-picker-row', ICON_DRAWING, () => {
        closedList.hidePopover()
        open(id)
      })
      row.querySelector('span').textContent = title
      return row
    }))
    if (closed.length === 0) closedList.hidePopover()
  }

  function open(id) {
    const drawing = drawings.get(id)
    if (!drawing) return
    if (!drawing.hasTab) {
      send({ type: 'close_drawing', id, closed: false })
      update(drawing)
    }
    views.show(id)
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
    nameFolder(drawing)
    drawings.set(drawing.id, drawing)
    if (closed) {
      if (drawing.hasTab) removeTab(drawing)
      else listClosed()
      return false
    }
    const added = !drawing.hasTab
    if (added) addTab(drawing)
    if (!added && !changed) {
      tell(drawing)
      return false
    }
    views.setTitle(drawing.id, drawing.title)
    render(drawing)
    views.mark(drawing.id)
    return added
  }

  // Code says which folder it's from, as two can have a file of the same name.
  function nameFolder({ dir, code }) {
    for (const source of Object.values(code.sources)) source.dir = dir
  }

  // What the header says of code that doesn't follow the working tree.
  function versionOf({ commit, ref, keptAt }, gone) {
    if (gone) return { textContent: 'Deleted', title: 'This code is no longer in the project. It is shown as it was drawn.' }
    if (commit) {
      const hash = commit.slice(0, 7)
      return { textContent: commit.startsWith(ref) ? hash : `${ref} (${hash})`, title: `As it is in commit ${commit}` }
    }
    if (!keptAt) return null
    return { textContent: `Snapshot from ${keptTime(keptAt)}`, title: 'The code and its changes as they were then. It does not follow edits.' }
  }

  // The code for each data-code element, by its key. An excerpt that hasn't
  // changed, nor its part of the diff, gives the same object as before.
  function codeOf(drawing) {
    const { excerpts, sources } = drawing.code
    const before = drawing.drawn
    drawing.drawn = Object.fromEntries(Object.entries(excerpts).map(([key, { source, range, marks, gone }]) => {
      const of = sources[source]
      const basis = [of.text, changesIn(of), JSON.stringify([source, range, marks, gone])]
      const last = before?.[key]
      if (last?.basis.every((part, i) => part === basis[i])) return [key, last]
      return [key, { basis, excerpt: { source, file: of.file, live: of.live, range, marks, version: versionOf(of, gone), rows: drawCode(of, range, basis[1]) } }]
    }))
    return Object.fromEntries(Object.entries(drawing.drawn).map(([key, { excerpt }]) => [key, excerpt]))
  }

  const showsLine = ({ code }, source, line) =>
    Object.values(code.excerpts).some(({ source: of, range: [from, to] }) => of === source && from <= line && line <= to)

  // Whether a drawing shows the row that find gives, and where.
  function rowIn(drawing, find) {
    for (const [source, of] of Object.entries(drawing.code.sources)) {
      const row = find(of)
      if (row && showsLine(drawing, source, row.at)) return { source, name: row.name }
    }
    return null
  }

  function commentsIn(drawing) {
    return Object.entries(drawing.code.sources).flatMap(([source, of]) => commentsOn(drawing, of).map(({ card, ...comment }) => {
      const box = card?.querySelector('textarea')
      return { ...comment, source, card: card?.innerHTML ?? null, ...(box && { text: box.value, caret: [box.selectionStart, box.selectionEnd] }) }
    }))
  }

  // Sends a drawing's frames what has changed in their code and the comments on
  // it, together, so that a comment is never beside the wrong line.
  function tell(drawing) {
    const frames = [drawing.frame, drawing.incoming].filter((frame) => framed.has(frame))
    if (!frames.length || waiting.has(drawing.dir)) return
    const code = codeOf(drawing)
    const comments = commentsIn(drawing)
    const offline = document.body.classList.contains('mg-offline')
    const now = JSON.stringify([comments, offline])
    for (const frame of frames) {
      const has = framed.get(frame)
      const changed = Object.entries(code).filter(([key, excerpt]) => has.code[key] !== excerpt)
      if (!changed.length && has.comments === now) continue
      framed.set(frame, { code, comments: now })
      frame.contentWindow.postMessage({ type: 'update', code: Object.fromEntries(changed), comments, offline }, '*')
    }
  }

  const isDark = () => document.documentElement.dataset.theme === 'dark'

  // Tells every frame, or those with a folder's drawings.
  function tellFrames(msg, dir) {
    for (const { frame, incoming, dir: of } of drawings.values()) {
      if (dir !== undefined && of !== dir) continue
      frame?.contentWindow.postMessage(msg, '*')
      incoming?.contentWindow.postMessage(msg, '*')
    }
  }

  new MutationObserver(() => tellFrames({ type: 'theme', dark: isDark() }))
    .observe(document.documentElement, { attributeFilter: ['data-theme'] })

  function tellAll() {
    for (const drawing of drawings.values()) tell(drawing)
  }

  // Puts the caret in a comment's box, once the frame has it.
  function write(drawing, frame, id) {
    tell(drawing)
    frame.postMessage({ type: 'write', id }, '*')
  }

  // Does to a card what the reviewer did to a frame's copy of it.
  function actOn(card, { type, action, text, caret, key, ctrlKey, metaKey }) {
    if (type === 'press') return [...card.querySelectorAll('[data-action]')].find((el) => el.dataset.action === action)?.click()
    const box = card.querySelector('textarea')
    if (!box) return
    if (type === 'key') return box.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey, metaKey }))
    if (box.readOnly) return
    box.value = text
    box.setSelectionRange(...caret)
    box.dispatchEvent(new Event('input'))
  }

  window.addEventListener('message', ({ source, data }) => {
    const drawing = [...drawings.values()].find(({ frame, incoming }) => source === frame?.contentWindow || source === incoming?.contentWindow)
    if (!drawing) return
    const incoming = source === drawing.incoming?.contentWindow
    switch (data?.type) {
      case 'ready':
        if (!incoming) break
        framed.set(drawing.incoming, { code: codeOf(drawing), comments: null })
        source.postMessage({ type: 'draw', html: drawing.html, code: framed.get(drawing.incoming).code, dark: isDark(), files: files.get(drawing.dir) ?? [], scroll: drawing.scroll }, '*')
        tell(drawing)
        break
      case 'drawn': {
        if (!incoming) break
        const resume = drawing.frame && document.activeElement === drawing.frame ? drawing.writing : null
        drawing.writing = null
        drawing.frame?.remove()
        drawing.frame = drawing.incoming
        drawing.incoming = null
        drawing.frame.className = drawing.id === views.shown() ? 'mg-shown' : ''
        if (drawing.landing) drawing.frame.contentWindow.postMessage(drawing.landing, '*')
        drawing.landing = null
        if (resume) {
          drawing.frame.focus()
          write(drawing, source, resume)
        }
        send({ type: 'drawing_report', version: drawing.version, width: data.width, problems: data.problems })
        break
      }
      case 'scroll':
        if (incoming) break
        drawing.scroll = Number(data.top) || 0
        onScroll()
        break
      case 'open':
        views.show(drawing.dir)
        openFile(drawing.dir, data.file, data.line)
        break
      case 'comment':
        if (Object.hasOwn(drawing.code.sources, data.source)) write(drawing, source, comment(drawing, drawing.code.sources[data.source], data.lines, data.block))
        break
      case 'toggle':
        toggleThread(data.id)
        break
      case 'press':
      case 'type':
      case 'key': {
        const card = Object.values(drawing.code.sources).flatMap((of) => commentsOn(drawing, of)).find(({ id }) => id === data.id)?.card
        if (!card) break
        actOn(card, data)
        if (data.action === 'write') write(drawing, source, data.id)
        break
      }
      case 'writing':
        if (!incoming) drawing.writing = data.id
        break
      case 'drawing':
        open(data.id)
        break
      case 'visit':
        if (/^(https?|mailto):/.test(data.url)) window.open(data.url, '_blank', 'noopener,noreferrer')
        break
    }
  })

  return {
    /** The drawing on show, or null for a diff. */
    shown: () => drawings.get(views.shown()) ?? null,
    /** Shows a drawing whose tab may be closed. */
    open,
    /**
     * Shows a row of code in a drawing that has it, the one on show if it does.
     * @param {(source: { file: string, text: string, commit?: string, keptAt?: number }) => import('./expand.js').FileRow | null} find
     *   the row in a source, if it has it
     */
    showRow(find) {
      const shown = views.shown()
      const all = [...drawings.values()].sort((a, b) => (b.id === shown) - (a.id === shown))
      for (const drawing of all) {
        const found = rowIn(drawing, find)
        if (!found) continue
        open(drawing.id)
        const landing = { type: 'land', ...found }
        if (drawing.incoming) drawing.landing = landing
        else drawing.frame.contentWindow.postMessage(landing, '*')
        return
      }
    },
    /** Whether a drawing shows a row, found as for `showRow`. */
    hasRow: (id, find) => Boolean(rowIn(drawings.get(id), find)),
    /** Shows the comments on code as they are, after a change to any. */
    tellComments: tellAll,
    /** Whether the reviewer is typing a comment in the drawing on show. */
    isWriting() {
      const { frame, writing } = drawings.get(views.shown()) ?? {}
      return Boolean(writing) && document.activeElement === frame
    },
    /** Takes the agent's new or changed drawing, and opens a new one if asked, unless that would interrupt. */
    draw(drawing, open) {
      if (update(drawing) && open && !wouldInterrupt(drawing)) views.show(drawing.id)
    },
    /** Takes the code that changed along with a folder's diff, to show once the page has drawn that diff if it is new. */
    setCode(dir, changes, newDiff) {
      if (newDiff) waiting.add(dir)
      for (const [id, { version, code }] of Object.entries(changes)) {
        const drawing = drawings.get(id)
        if (drawing?.version !== version) continue
        drawing.code = code
        nameFolder(drawing)
      }
      tellAll()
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
      if (opening) for (const id of drawings.keys()) views.unmark(id)
    },
    clear() {
      for (const drawing of drawings.values()) if (drawing.hasTab) removeTab(drawing)
      drawings.clear()
      listClosed()
    },
    /** The page has drawn a folder's diff with these paths, which a drawing can link to and whose changes its code shows. */
    setFiles(dir, paths) {
      files.set(dir, paths)
      tellFrames({ type: 'files', files: paths }, dir)
      waiting.delete(dir)
      tellAll()
    }
  }
}
