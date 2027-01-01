// The panel that lists every conversation, whether or not the diff has a place for it.

import { ICON_DISCUSSION, ICON_FOLD, ICON_X } from './icons.js'

/**
 * @param {object} options
 * @param {HTMLElement} options.panel
 * @param {HTMLElement} options.toggle opens the panel, and counts the unresolved threads
 * @param {HTMLElement} options.minimizeToggle turns the threads in the diff into bubbles
 * @param {HTMLElement} options.stage what the panel can slide over
 * @param {ReturnType<typeof import('./threads.js').createThreads>} options.threads
 * @param {ReturnType<typeof import('./comment-box.js').createCommentBoxes>} options.boxes
 * @param {ReturnType<typeof import('./earlier.js').createEarlier>} options.earlier
 */
export function createCommentsPanel({ panel, toggle, minimizeToggle, stage, threads, boxes, earlier }) {
  const list = panel.querySelector('#comments-list')
  const closeButton = panel.querySelector('#comments-close')
  const segments = panel.querySelectorAll('.mg-segment')
  // Thread id -> its card's element.
  const cards = new Map()
  let filter = 'unresolved'

  const isOpen = () => !panel.classList.contains('hidden')

  function render() {
    // In the order they were started, as the server sends them.
    const all = threads.all()
    const unresolved = all.filter(t => !t.resolved)
    toggle.querySelector('#comments-count').textContent = unresolved.length || ''
    toggle.title = `${unresolved.length} unresolved conversation${unresolved.length === 1 ? '' : 's'}`
    if (!isOpen()) return

    for (const seg of segments) {
      seg.classList.toggle('selected', seg.dataset.filter === filter)
      seg.querySelector('.mg-counter').textContent = seg.dataset.filter === 'all' ? all.length : unresolved.length
    }
    // A box being written in stays, even in a resolved thread.
    const shown = filter === 'all' ? all : all.filter(t => !t.resolved || t.reply?.view === 'panel')
    panel.querySelector('.mg-panel-summary').textContent =
      all.length ? `Showing ${shown.length} of ${all.length} conversation${all.length === 1 ? '' : 's'}` : ''

    const active = document.activeElement
    const focusId = active?.classList.contains('thread-reply-input') && list.contains(active)
      ? active.closest('[data-thread-id]')?.dataset.threadId
      : null
    cards.clear()
    for (const el of [...list.children]) if (!boxes.get(el)) el.remove()
    // Boxes left from a review that restarted stay last. Moving one would lose the caret.
    const box = list.firstElementChild
    for (const thread of shown) {
      const wrap = document.createElement('div')
      wrap.dataset.threadId = thread.id
      list.insertBefore(wrap, box)
      threads.mountInPanel(thread, wrap)
      cards.set(thread.id, wrap)
    }
    if (focusId) cards.get(focusId)?.querySelector('.thread-reply-input')?.focus()
    if (!shown.length && !box) {
      const empty = document.createElement('p')
      empty.className = 'mg-panel-empty'
      empty.textContent = all.length ? 'No unresolved conversations' : earlier.isEmpty() ? 'No conversations yet' : 'No conversations on these changes'
      list.append(empty)
    }
  }

  function open() {
    if (isOpen()) return
    panel.classList.remove('hidden')
    toggle.setAttribute('aria-pressed', 'true')
    localStorage.setItem('marginalia-panel', '1')
    render()
  }

  function close() {
    panel.classList.add('hidden')
    toggle.setAttribute('aria-pressed', 'false')
    localStorage.removeItem('marginalia-panel')
  }

  function showMinimized() {
    const minimized = threads.isMinimized()
    minimizeToggle.setAttribute('aria-pressed', String(minimized))
    minimizeToggle.title = minimized ? 'Show comments in the diff' : 'Minimize comments'
  }

  toggle.insertAdjacentHTML('afterbegin', ICON_DISCUSSION)
  minimizeToggle.innerHTML = ICON_FOLD
  closeButton.innerHTML = ICON_X
  toggle.addEventListener('click', () => {
    if (isOpen()) close()
    else open()
  })
  closeButton.addEventListener('click', close)
  for (const seg of segments) {
    seg.addEventListener('click', () => {
      filter = seg.dataset.filter
      render()
    })
  }
  minimizeToggle.addEventListener('click', () => {
    threads.setMinimized(!threads.isMinimized())
    showMinimized()
  })
  showMinimized()
  if (localStorage.getItem('marginalia-panel') === '1') open()

  return {
    render,
    /** Opens the panel at a thread. */
    show(id) {
      open()
      cards.get(id)?.scrollIntoView({ block: 'nearest' })
    },
    /** Takes boxes whose place has gone, below the threads. */
    addBoxes(els) {
      if (!els.length) return
      list.append(...els)
      open()
    },
    /** Over most of the stage, the panel would hide what it was used to go to. */
    uncoverStage() {
      const uncovered = panel.getBoundingClientRect().left - stage.getBoundingClientRect().left
      if (panel.classList.contains('mg-over') && uncovered < 320) close()
    }
  }
}
