// The folders open in the review, each with a tab for its diff. The one that
// what's on show is from, a diff or a drawing, is the current one: the line
// under the tabs, the file tree and a general comment are about that.

import { createCommentBoxes } from './comment-box.js'
import { createDiffView } from './diff-view.js'
import { ICON_FILE_DIFF } from './icons.js'

/**
 * @typedef {object} Worktree
 * @property {string} dir the folder, which names it in every message
 * @property {string} path the folder as its user would write it
 * @property {string | null} branch the one checked out, if any
 * @property {HTMLElement} container the diff's
 * @property {ReturnType<typeof createDiffView>} diff
 * @property {ReturnType<typeof createCommentBoxes>} boxes those for new comments on it
 * @property {string | null} base what it's compared with, null for HEAD
 * @property {string} from the commit its diff starts at
 * @property {{ everyMs: number, error: string | null }} poll
 */

/**
 * @param {object} options
 * @param {HTMLElement} options.host
 * @param {ReturnType<typeof import('./views.js').createViews>} options.views
 * @param {ReturnType<typeof import('./outbox.js').createOutbox>} options.outbox
 * @param {(path: string) => Promise<Response>} options.fetchApi
 * @param {(dir: string) => object[]} options.threadsIn
 * @param {(dir: string) => void} options.placeThreads puts a folder's threads in its diff, once drawn
 * @param {(dir: string, paths: string[]) => void} options.onDraw called before that, with the paths in the diff
 * @param {(path: string | null) => void} options.onFile called with the file now in view in the current one
 * @param {(worktree: Worktree) => void} options.onCurrent called when another is the current one
 */
export function createWorktrees({ host, views, outbox, fetchApi, threadsIn, placeThreads, onDraw, onFile, onCurrent }) {
  /** @type {Map<string, Worktree>} */
  const worktrees = new Map()
  let current = null
  let names = new Map()
  const all = () => [...worktrees.values()]

  function add({ dir, path, branch, base, from, poll }) {
    const container = document.createElement('section')
    container.className = 'mg-diff'
    container.ariaLabel = dir
    host.append(container)
    const diff = createDiffView({
      container,
      fetchBlob: (id) => fetchApi(`/api/blob/${id}?dir=${encodeURIComponent(dir)}`),
      comments: {
        all: () => [...threadsIn(dir), ...boxes.inDiff()],
        lift: () => boxes.lift(),
        place(drafts) {
          placeThreads(dir)
          boxes.place(drafts)
        },
        openOnLines: (path, rows) => boxes.openOnLines(path, rows),
        openOnFile: (path, firstRow) => boxes.openOnFile(path, firstRow)
      },
      onDraw: (paths) => onDraw(dir, paths),
      onFile(path) { if (current === worktree) onFile(path) },
      uncover: () => views.show(dir)
    })
    const boxes = createCommentBoxes({ dir, container, diff, outbox, currentDir: () => current.dir })
    const worktree = { dir, path, branch, container, diff, boxes, base, from, poll }
    worktrees.set(dir, worktree)
    views.add(dir, {
      icon: ICON_FILE_DIFF,
      isDiff: true,
      onSwitch(shown) {
        // Covered, a diff keeps its layout but takes no focus or clicks.
        container.inert = !shown
      },
      onRemove: () => container.remove()
    })
  }

  function nameTabs() {
    names = folderNames([...worktrees.keys()])
    for (const [dir, name] of names) views.setTitle(dir, names.size > 1 ? name : 'Diff', names.size > 1 ? dir : '')
  }

  return {
    /** @returns {Worktree | undefined} */
    get: (dir) => worktrees.get(dir),
    all,
    /** @returns {Worktree | null} null until the review's folders are known */
    current: () => current,
    setCurrent(dir) {
      const worktree = worktrees.get(dir)
      if (worktree === current) return
      current?.container.classList.remove('mg-current')
      worktree.container.classList.add('mg-current')
      current = worktree
      onCurrent(worktree)
    },

    /** What tells a folder from the others, or null when it's the only one. */
    nameOf: (dir) => names.size > 1 ? names.get(dir) ?? null : null,

    /** Opens a folder, without drawing its diff. */
    add(record) {
      add(record)
      nameTabs()
    },

    /**
     * Opens the review's folders and closes any others, without drawing a diff.
     * @returns {HTMLElement[]} the boxes that were being written in on those closed
     */
    set(records) {
      for (const record of records) {
        const open = worktrees.get(record.dir)
        if (open) Object.assign(open, { branch: record.branch, base: record.base, from: record.from, poll: record.poll })
        else add(record)
      }
      const open = new Set(records.map(({ dir }) => dir))
      const left = []
      for (const { dir, boxes } of all()) {
        if (open.has(dir)) continue
        worktrees.delete(dir)
        left.push(...boxes.release())
        views.remove(dir)
      }
      if (views.shown() === null) views.show(records[0].dir)
      nameTabs()
      return left
    },

    /** Makes a change to threads, and keeps what is in view in each diff where it was. */
    holdPlaces(change) {
      const places = all().map(({ diff }) => [diff, diff.captureView()])
      change()
      for (const [diff, place] of places) diff.restoreView(place)
    }
  }
}

/**
 * Names folders by as much of the end of their paths as it takes to tell them apart.
 * @param {string[]} dirs
 * @returns {Map<string, string>} each folder's name
 */
export function folderNames(dirs) {
  const parts = dirs.map((dir) => dir.split(/[\\/]/).filter(Boolean))
  const end = (i, length) => parts[i].slice(-length).join('/')
  return new Map(dirs.map((dir, i) => {
    let length = 1
    while (length < parts[i].length && parts.some((_, other) => other !== i && end(other, length) === end(i, length))) length++
    return [dir, end(i, length) || dir]
  }))
}
