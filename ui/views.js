// What the stage can show, a folder's diff or a drawing, and the tabs that
// switch between them. There are none while there is only one thing to show,
// and no other to add.

import { iconButton, nameButton } from './dom.js'
import { ICON_X } from './icons.js'

/**
 * @typedef {object} View
 * @property {string} icon
 * @property {boolean} [isDiff] a diff goes before the drawings, and one is always on show without them
 * @property {(shown: boolean) => void} onSwitch called as it comes on show or is covered
 * @property {() => void} [onClose] makes it one that can be closed
 * @property {() => void} [onRemove]
 */

/**
 * @param {object} options
 * @param {HTMLElement} options.bar
 * @param {HTMLElement} options.adder what adds another view, after the last tab
 * @param {(id: string) => void} options.onShow called with the view now on show
 */
export function createViews({ bar, adder, onShow }) {
  // id -> a View with its tab, and the tab's name and close buttons.
  const views = new Map()
  let shown = null
  // The diff to go back to from a drawing.
  let lastDiff = null

  function show(id) {
    if (!views.has(id)) return
    shown = id
    if (views.get(id).isDiff) lastDiff = id
    for (const [other, { tab, name, onSwitch }] of views) {
      const current = other === id
      name.ariaCurrent = current ? 'page' : null
      onSwitch(current)
      if (!current) continue
      name.classList.remove('mg-unseen')
      tab.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    onShow(id)
  }

  const hasBar = () => views.size > 1 || !adder.classList.contains('hidden')
  const showBar = () => bar.classList.toggle('hidden', !hasBar())

  return {
    show,
    /** The id of the view on show, or null before there is one. */
    shown: () => shown,
    /** The id of the diff on show, or else of the one to go back to. */
    lastDiff: () => lastDiff,

    /**
     * Adds a view, covered until it's shown.
     * @param {string} id
     * @param {View} view
     */
    add(id, view) {
      const name = nameButton('mg-view-name', view.icon, () => show(id))
      const close = view.onClose && iconButton('', ICON_X, '', view.onClose)
      const tab = document.createElement('div')
      tab.className = 'mg-view'
      tab.append(name, ...(close ? [close] : []))
      const firstDrawing = [...views.values()].find(({ isDiff }) => !isDiff)
      if (view.isDiff && firstDrawing) firstDrawing.tab.before(tab)
      else adder.before(tab)
      views.set(id, { ...view, tab, name, close })
      view.onSwitch(false)
      showBar()
    },

    /**
     * Takes a view away.
     * @param {string} id
     * @param {string} [next] the one to show if it was on show, by default the last diff
     */
    remove(id, next) {
      const view = views.get(id)
      if (!view) return
      view.tab.remove()
      view.onRemove?.()
      views.delete(id)
      if (id === lastDiff) lastDiff = [...views].find(([, { isDiff }]) => isDiff)?.[0] ?? null
      showBar()
      if (id !== shown) return
      shown = null
      show(next ?? lastDiff)
    },

    /** @param {string} [hint] what pointing at the name says */
    setTitle(id, title, hint = '') {
      const { name, close } = views.get(id)
      name.querySelector('span').textContent = title
      name.title = hint
      if (close) close.title = close.ariaLabel = `Close ${title}`
    },

    /** Shows what adds another view, while there is one to add. */
    setAdder(shown) {
      adder.classList.toggle('hidden', !shown)
      showBar()
    },

    /** Marks a view as having something new, unless it's on show. */
    mark(id) {
      if (id !== shown) views.get(id)?.name.classList.add('mg-unseen')
    },
    unmark: (id) => views.get(id)?.name.classList.remove('mg-unseen'),

    /** Moves the keyboard to the tab on show. Returns false when there are no tabs. */
    focus() {
      if (!hasBar()) return false
      views.get(shown).name.focus()
      return true
    }
  }
}
