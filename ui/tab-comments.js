// Comments in a drawing's tab: on the drawing, in a list under it, and on lines
// of the code it shows. The cards and boxes for those lines are kept out of
// sight, as the tab's frame shows copies of them.

import { createAnchor } from './anchor.js'
import { boxOf } from './comment-box.js'
import { fileLines, fileRows, findRows, textOf } from './expand.js'
import { filePaths } from './file-paths.js'
import { isFixed } from './targets.js'

/**
 * @param {object} options
 * @param {HTMLElement} options.button opens a box on the drawing on show; hidden while the diff is
 * @param {HTMLElement} options.lists holds each drawing's list
 * @param {HTMLElement} options.cards holds what goes under lines of code
 * @param {ReturnType<typeof import('./worktrees.js').createWorktrees>} options.worktrees
 * @param {ReturnType<typeof import('./drawings.js').createDrawings>} options.drawings
 */
export function createTabComments({ button, lists, cards, worktrees, drawings }) {
  button.addEventListener('click', commentOnTab)
  new MutationObserver(() => drawings.tellComments()).observe(cards, { subtree: true, childList: true, characterData: true, attributes: true })
  let drafts = 0

  const boxFor = (drawing, on) => worktrees.get(drawing.dir).boxes.createBox({ drawing, ...on })

  function listOf(id) {
    const found = [...lists.children].find((list) => list.dataset.drawing === id)
    if (found) return found
    const list = document.createElement('div')
    list.className = 'mg-tab-notes'
    list.dataset.drawing = id
    list.classList.toggle('hidden', drawings.shown()?.id !== id)
    lists.append(list)
    return list
  }

  function commentOnTab() {
    const drawing = drawings.shown()
    const list = listOf(drawing.id)
    const open = list.querySelector('.comment-input-row:not([data-draft]) textarea')
    if (open) return open.focus()
    const box = boxFor(drawing)
    list.append(box.el)
    box.el.scrollIntoView({ block: 'end' })
    box.focus()
  }

  // --- The code in a tab ---

  // The rows of a version of a file that a tab shows, deleted lines included.
  // Kept with the changes they were read from, until those or the file differ.
  const sourceRows = new WeakMap()
  function rowsOf(source) {
    const changes = changesIn(source)
    if (sourceRows.get(source)?.changes !== changes) sourceRows.set(source, { changes, file: fileRows(changes, fileLines(source.text)) })
    return sourceRows.get(source).file
  }

  // A file's part of the diff, for a kept copy as it was then.
  function changesIn({ dir, file, live, changes = null }) {
    return live ? worktrees.get(dir).diff.changesTo(file) : changes
  }

  // The path a comment on a kept copy carries: for a deleted line, the one it was deleted from.
  function pathIn({ file, changes }, { side }) {
    return side === 'left' && changes ? filePaths(changes).from : file
  }

  // A target as the diff makes, from the names of the first and last rows.
  function codeTarget(source, [first, last]) {
    const { live, commit, keptAt, from } = source
    const file = rowsOf(source)
    const [start, end] = [first, last].map((name) => file.rows.findIndex((row) => row.name === name))
    const rows = start === -1 ? [] : file.rows.slice(start, end + 1)
    if (!rows.length) return null
    const point = (row) => {
      // The agent reads a commit's version of a file as it does the diff's old side.
      const side = commit || row.right === null ? 'left' : 'right'
      return { side, anchor: createAnchor(file[side], row[side]) }
    }
    return {
      ...point(rows.at(-1)), commit, keptAt, kept: !live && !commit,
      // The commit that has a copy's deleted lines. The diff may have moved on from it.
      ...(from && rows.some(({ right }) => right === null) && { base: from }),
      ...(rows.length > 1 && { start: point(rows[0]), code: textOf(rows) })
    }
  }

  // A target with its lines numbered as in the file now, or null if they changed.
  function movedTarget(target, file) {
    const rows = findRows(target, file)
    if (!rows) return null
    const move = ({ side }, row) => ({ side, anchor: createAnchor(file[side], row[side]) })
    return { ...move(target, rows.at(-1)), ...(target.start && { start: move(target.start, rows[0]) }) }
  }

  // Whether a comment is on a line of this version of a file.
  function isAbout({ dir, file, target }, version) {
    return Boolean(target) && dir === version.dir && target.commit === version.commit && target.keptAt === version.keptAt &&
      (isFixed(target) ? file === pathIn(version, target) : worktrees.get(dir).diff.shownPath(file) === version.file)
  }

  // Finds the row a comment goes under in a version of a file, if it's on that version.
  function rowFinder(comment) {
    return (source) => isAbout(comment, source) ? findRows(comment.target, rowsOf(source))?.at(-1) ?? null : null
  }

  function linesOf(comment, source) {
    const rows = isAbout(comment, source) ? findRows(comment.target, rowsOf(source)) : null
    return rows && [rows[0].name, rows.at(-1).name]
  }

  // --- Boxes on that code ---

  // Under their lines or, if those have gone, under the drawing.
  function codeDrafts() {
    return [...cards.children, ...lists.querySelectorAll('[data-draft]')].map(boxOf).filter(Boolean)
  }

  // Keeps each open box by its line as the code in its tab changes.
  function placeDrafts(dir) {
    for (const box of codeDrafts()) {
      if (box.dir !== dir) continue
      const { el, target, drawing } = box
      const versions = Object.values(drawing.code.sources).filter((source) => isAbout(box, source))
      if (versions.length && !isFixed(target) && !target.kept) {
        const live = versions.find(({ live }) => live)
        box.follow(live ? movedTarget(target, rowsOf(live)) : null)
      }
      const away = box.changed ? !versions.length : !drawings.hasRow(drawing.id, rowFinder(box))
      const host = away ? listOf(drawing.id) : cards
      if (el.parentElement !== host) host.append(el)
      box.setAway(away)
    }
  }

  return {
    /** Shows the comments on a drawing, or none for a diff. */
    show(id) {
      button.classList.toggle('hidden', !id)
      for (const list of lists.children) list.classList.toggle('hidden', list.dataset.drawing !== id)
    },

    /** Puts a thread on a drawing in its list, above the box for a new one. */
    addThread(id, el) {
      const list = listOf(id)
      list.insertBefore(el, list.querySelector('.comment-input-row'))
    },

    /** Keeps a thread's card for the frames that show its line. */
    addCard: (el) => cards.append(el),

    changesIn,

    /** The names of the first and last rows a comment is on in a version of a file, or null if it isn't on that. */
    linesOf,

    /** Whether the drawing on show has a comment's line. */
    isShowing(comment) {
      const drawing = drawings.shown()
      return drawing !== null && comment.target !== null && drawings.hasRow(drawing.id, rowFinder(comment))
    },

    /** Goes to the drawing a comment is on, or to its line in one that shows that. */
    goTo(comment) {
      if (comment.drawing) drawings.open(comment.drawing.id)
      else drawings.showRow(rowFinder(comment))
    },

    /** Opens a box on lines of a drawing's code, or finds the one already open, and returns its id. */
    openOnCode(drawing, source, lines, block) {
      const target = codeTarget(source, lines)
      if (!target) return null
      const file = pathIn(source, target)
      const isOn = (other) => ['side', 'commit', 'keptAt', 'kept'].every((key) => other[key] === target[key]) && other.anchor.line === target.anchor.line
      const open = codeDrafts().find((box) => box.drawing === drawing && box.file === file && isOn(box.target))
      if (open) return open.el.dataset.draft
      const box = boxFor(drawing, { file, target })
      box.block = block
      box.el.dataset.draft = `d_${++drafts}`
      cards.append(box.el)
      placeDrafts(drawing.dir)
      return box.el.dataset.draft
    },

    /** Keeps the boxes on a folder's code by their lines, once that or its diff has changed. */
    placeDrafts,

    /** The boxes open on a version of a file, for a drawing that shows it. */
    draftsOn(drawing, source) {
      return [...cards.children].map(boxOf)
        .filter((box) => box?.drawing?.id === drawing.id && isAbout(box, source))
        .map((box) => ({ id: box.el.dataset.draft, lines: box.changed ? null : linesOf(box, source), card: box.el, block: box.block }))
    },

    /** Gives up the boxes left open, as their drawings have gone. */
    release() {
      const left = [...lists.querySelectorAll('.comment-input-row'), ...cards.querySelectorAll('.comment-input-row')].map(boxOf)
      for (const box of left) box.leaveDrawing()
      lists.replaceChildren()
      return left.map(({ el }) => el)
    }
  }
}
