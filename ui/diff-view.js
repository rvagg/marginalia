// A worktree's diff, as the page shows it. Each new version is drawn from
// scratch, and what the reviewer was looking at stays where it was.
//
// The page knows a file by its new path, which its wrapper carries as
// data-path; a comment on an old line is sent with the old path.

import { createAnchor, locateAnchor } from './anchor.js'
import { iconButton } from './dom.js'
import { drawDiff, parseLineInfo, splitFiles } from './draw-diff.js'
import { commentRanges, hiddenGaps, newBlobId, stepRange } from './expand.js'
import { buildFileHeader, modeChange } from './file-header.js'
import { sortFileDiffs } from './file-order.js'
import { filePaths } from './file-paths.js'
import { createHiddenLines } from './hidden-lines.js'
import { ICON_FOLD, ICON_FOLD_DOWN, ICON_FOLD_UP, ICON_UNFOLD } from './icons.js'
import { pickLines, rowsBetween } from './pick-lines.js'
import { isFixed } from './targets.js'

const EXPAND_STEPS = {
  up: [ICON_FOLD_UP, ({ to }) => `Expand up from line ${to + 1}`],
  down: [ICON_FOLD_DOWN, ({ from }) => `Expand down from line ${from - 1}`],
  all: [ICON_UNFOLD, ({ from, to }) => from === to ? `Expand line ${from}` : `Expand lines ${from} to ${to}`]
}

/**
 * @typedef {object} Comment a thread, or what a box for a new comment holds
 * @property {string | null} file
 * @property {object | null} target the lines it's on, as in ui/targets.js
 */

/**
 * What goes among the diff's lines. Drawing a diff removes it all.
 * @typedef {object} DiffComments
 * @property {() => Comment[]} all those whose lines the diff keeps open
 * @property {() => object[]} lift takes the boxes being written in out of the diff
 * @property {(boxes: object[]) => void} place puts the threads and those boxes in the diff just drawn
 * @property {(path: string, rows: HTMLElement[]) => void} openOnLines
 * @property {(path: string, firstRow: HTMLElement) => void} openOnFile
 */

/**
 * @param {object} options
 * @param {HTMLElement} options.container
 * @param {(id: string) => Promise<Response>} options.fetchBlob gets the new version of a file, by its blob ID
 * @param {DiffComments} options.comments
 * @param {(paths: string[]) => void} options.onDraw called with the files' paths, old ones
 *   included, once they're drawn and before their comments are
 * @param {(path: string | null) => void} options.onFile called with the file now at the top of the view
 * @param {() => void} options.uncover brings the diff to the front
 */
export function createDiffView({ container, fetchBlob, comments, onDraw, onFile, uncover }) {
  const hiddenLines = createHiddenLines(fetchBlob)
  // The diff the server last sent; a render still waiting on an earlier one gives way.
  let latestDiff = ''
  // path -> its part of the last diff that had any files.
  let lastFileDiffs = new Map()
  const viewedFiles = new Set()
  const collapsedFiles = new Map()
  // path -> { wrapper, chunk, shown, oldPath, status, left, right, setCollapsed }:
  // chunk is its part of the diff as sent, and shown as drawn, with its opened
  // lines; each side holds line -> text and line -> row.
  let diffIndex = new Map()
  // Old path -> new path.
  let renames = new Map()

  const emptyState = document.createElement('p')
  emptyState.className = 'mg-stage-note'
  emptyState.textContent = 'No changes detected. Edit some files and they will appear here.'

  // --- Drawing ---

  // Opened lines stay open through an edit, so the file's new version comes first.
  async function showDiff(diffText) {
    latestDiff = diffText
    const edited = hiddenLines.editedIn(diffText)
    if (edited.length && !await hiddenLines.follow(edited, () => latestDiff === diffText)) return
    renderDiff()
  }

  // Returns whether what the reader was looking at is still there.
  function renderDiff() {
    if (latestDiff.trim() === '') {
      const boxes = comments.lift()
      container.replaceChildren(emptyState)
      indexDiff([])
      comments.place(boxes)
      return false
    }

    const view = captureView()
    const chunks = splitFiles(sortFileDiffs(latestDiff))
    unmarkChanged(chunks)
    const shown = chunks.map((chunk) => hiddenLines.expandChunk(chunk, commentTargets))
    const boxes = comments.lift()
    drawDiff(container, shown.join(''))
    indexDiff(chunks, shown)
    buildFileHeaders(chunks)
    addExpanders(chunks, shown)
    attachGutterHandlers()
    comments.place(boxes)
    return restoreView(view)
  }

  // A viewed file is to be looked at again once its diff changes.
  function unmarkChanged(chunks) {
    const fileDiffs = new Map(chunks.map((chunk) => [filePaths(chunk).to, chunk]))
    for (const file of viewedFiles) {
      if (!fileDiffs.has(file) || fileDiffs.get(file) === lastFileDiffs.get(file)) continue
      viewedFiles.delete(file)
      collapsedFiles.delete(file)
    }
    lastFileDiffs = fileDiffs
  }

  function fileWrappers() {
    return container.querySelectorAll('.d2h-file-wrapper')
  }

  function indexDiff(chunks, shown = chunks) {
    diffIndex = new Map()
    renames = new Map()
    for (const [i, wrapper] of fileWrappers().entries()) {
      const { from, to } = filePaths(chunks[i])
      wrapper.dataset.path = to
      if (from !== to) renames.set(from, to)
      const entry = {
        wrapper,
        chunk: chunks[i],
        shown: shown[i],
        oldPath: from,
        status: wrapper.querySelector('.d2h-tag')?.className.match(/d2h-(added|deleted|moved|changed)/)?.[1] ?? 'changed',
        left: { texts: new Map(), rows: new Map() },
        right: { texts: new Map(), rows: new Map() }
      }
      for (const row of wrapper.querySelectorAll('tr')) {
        const numEl = row.querySelector('.d2h-code-linenumber')
        if (!numEl) continue
        const text = row.querySelector('.d2h-code-line-ctn')?.textContent ?? ''
        const oldLine = parseInt(numEl.querySelector('.line-num1')?.textContent ?? '', 10)
        const newLine = parseInt(numEl.querySelector('.line-num2')?.textContent ?? '', 10)
        for (const [side, line] of [['left', oldLine], ['right', newLine]]) {
          if (isNaN(line)) continue
          entry[side].texts.set(line, text)
          entry[side].rows.set(line, row)
        }
      }
      diffIndex.set(to, entry)
    }
    onDraw([...diffIndex.keys(), ...renames.keys()])
  }

  // The path the page knows a comment's file by, which also finds one made
  // before the file was renamed. Git sees a rename only when nothing is left at
  // the old path, so that never names another file in the diff.
  function shownPath(file) {
    return renames.get(file) ?? file
  }

  function attachGutterHandlers() {
    for (const el of container.querySelectorAll('.d2h-code-linenumber:not(.d2h-info)')) {
      el.addEventListener('pointerdown', (e) => {
        const { path } = el.closest('.d2h-file-wrapper').dataset
        if (parseLineInfo(el)) pickLines(e, el, (rows) => comments.openOnLines(path, rows))
      })
      el.addEventListener('click', (e) => e.stopPropagation())
    }
  }

  // diff2html draws the files in the order of their chunks.
  function buildFileHeaders(chunks) {
    for (const [i, wrapper] of fileWrappers().entries()) {
      const { path } = wrapper.dataset
      diffIndex.get(path).setCollapsed = buildFileHeader(wrapper, {
        path,
        mode: modeChange(chunks[i]),
        viewed: viewedFiles.has(path),
        collapsed: collapsedFiles.get(path) ?? viewedFiles.has(path),
        onViewed: (viewed) => { viewed ? viewedFiles.add(path) : viewedFiles.delete(path) },
        onCollapsed: (collapsed) => collapsedFiles.set(path, collapsed),
        onComment: (firstRow) => comments.openOnFile(path, firstRow)
      })
    }
  }

  // --- Hidden lines ---

  // Each hunk's header row opens the lines hidden above it, and a row after
  // the last hunk opens the rest of the file. shown is what was drawn: chunks
  // with their opened lines.
  function addExpanders(chunks, shown) {
    for (const [i, wrapper] of fileWrappers().entries()) {
      const chunk = chunks[i]
      const file = wrapper.dataset.path
      if (!hiddenLines.canExpand(chunk)) continue
      const expansion = hiddenLines.expansionOf(chunk)
      const gaps = hiddenGaps(shown[i], expansion?.lines.length)
      const opened = Boolean(expansion && (expansion.all || expansion.ranges.length))
      if (!gaps.length && !opened) continue

      const headerRows = [...wrapper.querySelectorAll('.d2h-diff-tbody > tr')].filter((row) => row.querySelector('td.d2h-info'))
      for (const gap of gaps) {
        const row = headerRows[gap.hunk] ?? endRow(wrapper)
        for (const step of gap.steps) {
          const [icon, label] = EXPAND_STEPS[step]
          const btn = iconButton('mg-expand', icon, label(gap), () => {
            void expandFile(chunk, file, (exp) => { exp.ranges.push(stepRange(gap, step)) })
          })
          btn.dataset.expand = `${i}:${gap.hunk}:${step}`
          row.firstElementChild.append(btn)
        }
      }

      const open = opened && (expansion.all || !gaps.length)
      const fileBtn = iconButton('mg-expand-file', open ? ICON_FOLD : ICON_UNFOLD, open ? 'Collapse unchanged lines' : 'Expand all lines', () => {
        if (open) {
          const inside = wrapper.getBoundingClientRect().top < container.getBoundingClientRect().top
          Object.assign(expansion, { ranges: [], all: false })
          // Collapsed from among its opened lines, the file would leave the view.
          if (!renderExpanded() && inside) fileWrappers()[i].scrollIntoView({ block: 'start', behavior: 'instant' })
        } else {
          void expandFile(chunk, file, (exp) => { exp.all = true })
        }
      })
      fileBtn.dataset.expand = `${i}:file`
      wrapper.querySelector('.mg-copy-path')?.after(fileBtn)
    }
  }

  function endRow(wrapper) {
    const row = document.createElement('tr')
    row.innerHTML = '<td class="d2h-code-linenumber d2h-info"></td><td class="d2h-info"></td>'
    wrapper.querySelector('.d2h-diff-tbody').append(row)
    return row
  }

  // The render replaces the button just pressed; its successor takes the focus.
  function renderExpanded() {
    const pressed = document.activeElement?.dataset.expand
    const held = renderDiff()
    if (pressed) container.querySelector(`[data-expand="${pressed}"]`)?.focus({ preventScroll: true })
    return held
  }

  const loadVersion = (chunk, file) => hiddenLines.load(chunk, file, () => latestDiff.includes(chunk))

  async function expandFile(chunk, file, change) {
    if (!await loadVersion(chunk, file)) return
    const expansion = hiddenLines.expansionOf(chunk)
    if (expansion) change(expansion)
    renderExpanded()
  }

  // --- Comments on hidden lines ---

  // Their lines show whatever else is open, so a reload or a collapse keeps
  // them in the diff.
  function commentTargets(path) {
    return comments.all()
      .filter(({ file, target }) => target && !isFixed(target) && shownPath(file) === path)
      .map(({ target }) => target)
  }

  // Files to search for a comment's line that the diff doesn't show, or shows
  // only a near match for.
  const searches = new Set()

  // Returns whether the file is still to be searched.
  function searchFile(file) {
    const chunk = diffIndex.get(file)?.chunk
    if (!chunk || !newBlobId(chunk) || !hiddenLines.canExpand(chunk) || hiddenLines.expansionOf(chunk) || !commentTargets(file).length) return false
    if (!searches.size) queueMicrotask(runSearches)
    searches.add(file)
    return true
  }

  async function runSearches() {
    const files = [...searches]
    searches.clear()
    const found = await Promise.all(files.map(async (file) => {
      const chunk = diffIndex.get(file)?.chunk
      if (!chunk || !await loadVersion(chunk, file)) return false
      const lines = hiddenLines.expansionOf(chunk)?.lines
      return Boolean(lines) && commentRanges(chunk, lines, commentTargets(file)).length > 0
    }))
    if (found.includes(true)) renderDiff()
  }

  // Whether a comment is on lines that the drawn diff hides, in a file already searched.
  function isHidden({ file, target }) {
    const entry = target && !isFixed(target) && diffIndex.get(shownPath(file))
    const lines = entry && hiddenLines.expansionOf(entry.chunk)?.lines
    return Boolean(lines) && commentRanges(entry.shown, lines, [target]).length > 0
  }

  // --- Finding lines ---

  // A line or a range of lines: target names the last line, and target.start
  // the first when there is more than one. code holds the range's text.
  function lineTarget(path, rows) {
    const lines = diffIndex.get(path)
    const point = (row) => {
      const info = parseLineInfo(row.querySelector('.d2h-code-linenumber'))
      const anchor = info && lines?.[info.side] && createAnchor(lines[info.side].texts, info.line)
      return anchor ? { side: info.side, anchor } : null
    }
    const end = point(rows.at(-1))
    if (!end) return null
    if (rows.length === 1) return end
    const start = point(rows[0])
    if (!start) return null
    return { ...end, start, code: rangeText(rows) }
  }

  function rangeText(rows) {
    return rows.map(row => row.querySelector('.d2h-code-line-ctn')?.textContent ?? '').join('\n')
  }

  // Finds a line or range target in the current diff, refreshing its anchors.
  // A range must still be whole: its ends in order within one hunk and the
  // lines between unchanged. Returns its rows, or null when it's outdated.
  function locateRange(file, target) {
    const path = shownPath(file)
    const end = placeTarget(path, target)
    if (!end) return null
    if (!target.start) return [end]
    const start = placeTarget(path, target.start)
    const rows = start && rowsBetween(start, end)
    if (!rows || rows[0] !== start || rows.at(-1) !== end) return null
    if (target.code !== undefined && rangeText(rows) !== target.code) return null
    return rows
  }

  // Find a line target in the current diff and refresh its anchor there.
  // Returns the row, or null when the line changed or left the diff.
  function placeTarget(path, target) {
    const lines = diffIndex.get(path)?.[target.side]
    if (!lines) return null
    const found = locateAnchor(target.anchor, lines.texts)
    // Until the file is searched, a near match may stand in for a hidden line,
    // and mustn't replace its anchor.
    const provisional = found?.fuzz !== 0 && searchFile(path)
    if (!found) return null
    if (!provisional) target.anchor = createAnchor(lines.texts, found.line)
    return lines.rows.get(found.line)
  }

  // --- The reviewer's place ---

  // What the reader is looking at, held at the same height through a diff
  // update: the box being typed in, else the line at the top of the view.
  function captureView() {
    const top = container.getBoundingClientRect().top
    const offset = (el) => el.getBoundingClientRect().top - top
    const view = { scrollTop: container.scrollTop, focus: null, line: null }

    const row = container.contains(document.activeElement) ? document.activeElement.closest('tr') : null
    if (row?.dataset.threadId) view.focus = { thread: row.dataset.threadId, offset: offset(row) }
    else if (row?.classList.contains('comment-input-row')) view.focus = { input: true, offset: offset(row) }

    const lineRow = topLineRow(top)
    const path = lineRow?.closest('.d2h-file-wrapper')?.dataset.path
    const info = lineRow && parseLineInfo(lineRow.querySelector('.d2h-code-linenumber'))
    const anchor = info && diffIndex.has(path) && createAnchor(diffIndex.get(path)[info.side].texts, info.line)
    if (anchor) view.line = { file: path, target: { side: info.side, anchor }, offset: offset(lineRow) }
    return view
  }

  // Returns whether what the reader was looking at is still there.
  function restoreView(view) {
    container.scrollTop = view.scrollTop
    const top = container.getBoundingClientRect().top
    const hold = (el, offset) => {
      if (!el) return false
      container.scrollTop += el.getBoundingClientRect().top - top - offset
      return true
    }
    const { focus, line } = view
    if (focus?.thread && hold(container.querySelector(`tr[data-thread-id="${focus.thread}"]`), focus.offset)) return true
    if (focus?.input && hold(document.activeElement?.closest('.comment-input-row'), focus.offset)) return true
    return Boolean(line) && hold(locateRange(line.file, line.target)?.[0], line.offset)
  }

  // The first diff line at the top of the view, under any sticky header;
  // a comment row there counts as the line above it.
  function topLineRow(top) {
    const { left, width } = container.getBoundingClientRect()
    // Covered, the diff is inert, which would hide it from the search.
    const { inert } = container
    container.inert = false
    const found = document.elementsFromPoint(left + width / 2, top + 1)
    container.inert = inert
    let row = found.filter((el) => container.contains(el)).map((el) => el.closest('.d2h-diff-tbody > tr')).find(Boolean)
    while (row && !row.querySelector('.d2h-code-linenumber')) row = row.previousElementSibling
    return row ?? null
  }

  // The file at the top of the view is the one whose section holds it, or the
  // file last gone to until the view moves from where that left it: a short
  // file near the end can't reach the top.
  let jump = null
  function fileInView() {
    if (jump?.top === container.scrollTop && diffIndex.has(jump.path)) return jump.path
    jump = null
    const top = container.getBoundingClientRect().top + 1
    let current = null
    for (const [file, entry] of diffIndex) {
      if (entry.wrapper.getBoundingClientRect().top > top) break
      current = file
    }
    return current ?? diffIndex.keys().next().value ?? null
  }

  let scrollFrame = 0
  container.addEventListener('scroll', () => {
    scrollFrame ||= requestAnimationFrame(() => {
      scrollFrame = 0
      onFile(fileInView())
    })
  })

  function goToFile(path) {
    uncover()
    diffIndex.get(path)?.wrapper.scrollIntoView({ block: 'start', behavior: 'instant' })
    jump = { path, top: container.scrollTop }
    onFile(path)
  }

  return {
    show: showDiff,
    /** Draws the diff again, for comments whose lines it hides. */
    redraw: renderDiff,
    isLatest: (diffText) => diffText === latestDiff,
    /** Lets the files that couldn't be fetched while disconnected be asked for again. */
    retry: hiddenLines.retry,

    files: () => [...diffIndex].map(([path, { oldPath, status }]) => ({ path, oldPath, status })),
    has: (file) => diffIndex.has(shownPath(file)),
    shownPath,
    oldPath: (path) => diffIndex.get(path)?.oldPath ?? path,
    /** A file's part of the diff, or null if it has none. */
    changesTo: (path) => diffIndex.get(path)?.chunk ?? null,

    lineTarget,
    locateRange,
    isHidden,
    /** The row that what's on the whole file goes above, or null if the file isn't in the diff. */
    topRow: (file) => diffIndex.get(shownPath(file))?.wrapper.querySelector('.d2h-diff-tbody > tr') ?? null,

    captureView,
    restoreView,
    fileInView,
    goToFile,
    /** Opens a file that was closed. A Viewed mark stays. */
    openFile: (file) => { diffIndex.get(shownPath(file))?.setCollapsed(false) },

    /** Goes to a file, and to a line of its new version if one is given. */
    async showLine(file, line) {
      const path = shownPath(file)
      if (!diffIndex.has(path)) return
      goToFile(path)
      if (!line) return
      const { chunk, setCollapsed } = diffIndex.get(path)
      setCollapsed(false)
      const findRow = () => diffIndex.get(path)?.right.rows.get(line)
      if (!findRow()) {
        await expandFile(chunk, path, ({ lines, ranges }) => {
          if (line <= lines.length) ranges.push([Math.max(1, line - 3), Math.min(lines.length, line + 3)])
        })
      }
      const row = findRow()
      if (!row) return
      row.scrollIntoView({ block: 'center', behavior: 'instant' })
      row.classList.add('mg-landed')
      row.addEventListener('animationend', () => row.classList.remove('mg-landed'), { once: true })
    },

    /**
     * Rewrapping a large diff takes too long to follow a drag, so while a panel
     * is resized, files out of view keep the height they had.
     */
    skipHiddenFiles(skip) {
      const view = captureView()
      const heights = Array.from(fileWrappers(), (wrapper) => wrapper.clientHeight)
      for (const [i, wrapper] of fileWrappers().entries()) {
        wrapper.style.containIntrinsicHeight = skip ? `${heights[i]}px` : ''
        wrapper.style.contentVisibility = skip ? 'auto' : ''
      }
      restoreView(view)
    }
  }
}
