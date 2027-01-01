// The line under the tabs, which says where what's on show is from: its folder,
// the branch that has checked out, and the base of a diff or the file of a drawing.

import { ICON_BRANCH } from './icons.js'

/** @param {HTMLElement} line */
export function createWhere(line) {
  const part = (name) => line.querySelector(`.mg-where-${name}`)
  const base = line.querySelector('#base')
  part('branch').insertAdjacentHTML('beforebegin', ICON_BRANCH)

  function set(name, text, hint = text) {
    part(name).textContent = text
    part(name).title = hint
  }

  /**
   * @param {import('./worktrees.js').Worktree} worktree
   * @param {{ file: string } | null} drawing the one on show, if it isn't the worktree's diff
   */
  function show({ dir, path, branch, base: against, from }, drawing) {
    line.classList.remove('hidden')
    line.classList.toggle('mg-where-drawing', drawing !== null)
    // The direction that cuts the start of a long path would also move its slashes.
    const name = document.createElement('bdi')
    name.textContent = path
    part('dir').replaceChildren(name)
    part('dir').title = dir
    set('branch', branch ?? 'no branch', branch === null ? 'HEAD is detached: no branch is checked out here' : `The branch checked out here: ${branch}`)
    set('file', drawing ? within(dir, drawing.file) : '', drawing?.file)

    base.querySelector('.mg-base-name').textContent = against ?? 'HEAD'
    // A base given as a hash already says where the diff starts, if it starts there.
    base.querySelector('.mg-base-from').textContent = against && !from.startsWith(against) ? from.slice(0, 7) : ''
    base.title = against ? `The diff starts at ${from}, the merge-base of ${against} and HEAD` : `The diff starts at HEAD, ${from}`
  }

  return {
    show,
    /** Draws an edge for what's on show to scroll under, as a file's header that sticks there has none. */
    setScrolled(scrolled) { line.classList.toggle('mg-scrolled', scrolled) }
  }
}

// A file's path from a folder, or only its name if it's elsewhere.
function within(dir, file) {
  const path = file.replaceAll('\\', '/')
  return path.startsWith(`${dir}/`) ? path.slice(dir.length + 1) : path.split('/').pop()
}
