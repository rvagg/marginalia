// The widths of the file tree and Comments panel. Each sits beside the diff
// while there's room, and otherwise slides over it.

/** GitHub's breakpoint for showing the tree beside the diff. */
export const TREE_BESIDE = 1012
// What GitHub leaves the diff when its tree is dragged wide.
const DIFF_MIN = 512
const TREE = { min: 160, width: 296 }
const COMMENTS = { min: 320, width: 480 }
// GitHub's step for an arrow key.
const KEY_STEP = 3

const clamp = (width, min, max) => Math.min(Math.max(width, min), max)

/**
 * Fits the panels into the page. A panel narrowed below its default width fits
 * beside the diff in a smaller window; one widened beyond it gives way first.
 * @param {number} room the page's width
 * @param {object} wanted the widths the reviewer chose, or the defaults
 * @param {number | null} [wanted.tree] null when closed, so it takes no room
 * @param {number} [wanted.comments]
 */
export function layOutPanels(room, { tree = TREE.width, comments = COMMENTS.width } = {}) {
  const treeOver = room < TREE_BESIDE
  const treeMax = treeOver ? room : room - DIFF_MIN
  const treeWidth = clamp(tree ?? TREE.width, TREE.min, treeMax)

  const beside = room - DIFF_MIN - (tree === null || treeOver ? 0 : treeWidth)
  const commentsOver = beside < clamp(comments, COMMENTS.min, COMMENTS.width)
  const commentsMax = beside < COMMENTS.width ? room : beside
  return {
    tree: { width: treeWidth, min: TREE.min, max: treeMax, over: treeOver },
    comments: { width: clamp(comments, COMMENTS.min, commentsMax), min: COMMENTS.min, max: commentsMax, over: commentsOver }
  }
}

/**
 * Lets the reviewer drag each panel's edge, and remembers the widths.
 * @param {object} options
 * @param {HTMLElement} options.tree each panel is followed by its handle
 * @param {HTMLElement} options.comments
 * @param {(dragging: boolean) => void} options.onDrag called as a drag starts and ends
 * @returns {() => void} lays the panels out again, for when the tree opens or closes
 */
export function createPanels({ tree, comments, onDrag }) {
  const panels = { tree, comments }
  const key = (name) => `marginalia-${name}-width`
  const wanted = (name) => Number(localStorage.getItem(key(name))) || undefined
  let room
  let layout

  function measure() {
    room = document.documentElement.clientWidth
    update()
  }

  function update() {
    layout = layOutPanels(room, {
      tree: tree.classList.contains('hidden') ? null : wanted('tree'),
      comments: wanted('comments')
    })
    for (const [name, panel] of Object.entries(panels)) {
      const { width, min, max, over } = layout[name]
      panel.parentElement.style.setProperty(`--mg-${name}-width`, `${width}px`)
      panel.classList.toggle('mg-over', over)
      const handle = panel.nextElementSibling
      handle.setAttribute('aria-valuenow', width)
      handle.setAttribute('aria-valuemin', min)
      handle.setAttribute('aria-valuemax', max)
    }
  }

  for (const [name, panel] of Object.entries(panels)) {
    const handle = panel.nextElementSibling
    // Moving right widens the tree and narrows the comments.
    const right = name === 'tree' ? 1 : -1

    function resize(width) {
      const { min, max } = layout[name]
      localStorage.setItem(key(name), clamp(Math.round(width), min, max))
      update()
    }

    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      e.preventDefault()
      handle.setPointerCapture(e.pointerId)
      const { width } = layout[name]
      const drag = (ev) => resize(width + (ev.clientX - e.clientX) * right)
      onDrag(true)
      handle.addEventListener('pointermove', drag)
      handle.addEventListener('lostpointercapture', () => {
        handle.removeEventListener('pointermove', drag)
        onDrag(false)
      }, { once: true })
    })
    handle.addEventListener('dblclick', () => {
      localStorage.removeItem(key(name))
      update()
    })
    handle.addEventListener('keydown', (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return
      const { width, min, max } = layout[name]
      const to = { ArrowLeft: width - KEY_STEP * right, ArrowRight: width + KEY_STEP * right, Home: min, End: max }[e.key]
      if (to === undefined) return
      e.preventDefault()
      resize(to)
    })
  }
  window.addEventListener('resize', measure)
  measure()
  return update
}
