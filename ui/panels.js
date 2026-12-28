// The sizes of the file tree, the Comments panel and a tab's comments. The first
// two sit beside the diff while there's room, and otherwise slide over it.

/** GitHub's breakpoint for showing the tree beside the diff. */
export const TREE_BESIDE = 1012
// What GitHub leaves the diff when its tree is dragged wide.
const DIFF_MIN = 512
const TREE = { min: 160, width: 296 }
const COMMENTS = { min: 320, width: 480 }
const TAB_COMMENTS_MIN = 96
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
 * Resizes something by its edge: dragged, moved with the arrow keys, or
 * double-clicked for the default size.
 * @param {HTMLElement} handle
 * @param {object} options
 * @param {1 | -1} options.grows 1 if moving the edge right or down makes it bigger
 * @param {() => { now: number, min: number, max: number }} options.size
 * @param {(size: number) => void} options.resize
 * @param {() => void} options.reset
 * @param {(dragging: boolean) => void} [options.onDrag] called as a drag starts and ends
 */
function attachHandle(handle, { grows, size, resize, reset, onDrag }) {
  const upright = handle.getAttribute('aria-orientation') === 'vertical'
  const at = (e) => upright ? e.clientX : e.clientY
  const [back, forward] = upright ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown']

  function resizeTo(to) {
    const { min, max } = size()
    resize(clamp(Math.round(to), min, max))
  }

  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    handle.setPointerCapture(e.pointerId)
    const { now } = size()
    const drag = (ev) => resizeTo(now + (at(ev) - at(e)) * grows)
    onDrag?.(true)
    handle.addEventListener('pointermove', drag)
    handle.addEventListener('lostpointercapture', () => {
      handle.removeEventListener('pointermove', drag)
      onDrag?.(false)
    }, { once: true })
  })
  handle.addEventListener('dblclick', reset)
  handle.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const { now, min, max } = size()
    const to = { [back]: now - KEY_STEP * grows, [forward]: now + KEY_STEP * grows, Home: min, End: max }[e.key]
    if (to === undefined) return
    e.preventDefault()
    resizeTo(to)
  })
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
    attachHandle(panel.nextElementSibling, {
      // Moving right widens the tree and narrows the comments.
      grows: name === 'tree' ? 1 : -1,
      size: () => ({ now: layout[name].width, ...layout[name] }),
      resize(width) {
        localStorage.setItem(key(name), width)
        update()
      },
      reset() {
        localStorage.removeItem(key(name))
        update()
      },
      onDrag
    })
  }
  window.addEventListener('resize', measure)
  measure()
  return update
}

/**
 * Lets the reviewer drag the top edge of the comments under a tab, and
 * remembers how tall they may grow. They take less when there's less to show,
 * and ui/style.css keeps some room for the drawing.
 * @param {HTMLElement} comments followed by its handle
 */
export function createTabPanel(comments) {
  const KEY = 'marginalia-tab-comments-height'
  const stage = comments.parentElement
  const handle = comments.nextElementSibling

  function update() {
    // The latest message stays in view.
    const atEnd = comments.scrollTop + comments.clientHeight >= comments.scrollHeight - 1
    const height = Number(localStorage.getItem(KEY))
    if (height) stage.style.setProperty('--mg-tab-comments-height', `${height}px`)
    else stage.style.removeProperty('--mg-tab-comments-height')
    if (atEnd) comments.scrollTop = comments.scrollHeight
  }

  attachHandle(handle, {
    grows: -1,
    size: () => ({ now: comments.offsetHeight, min: TAB_COMMENTS_MIN, max: stage.clientHeight }),
    resize(height) {
      localStorage.setItem(KEY, height)
      update()
    },
    reset() {
      localStorage.removeItem(KEY)
      update()
    }
  })
  new ResizeObserver(() => {
    handle.setAttribute('aria-valuenow', Math.round(comments.offsetHeight / stage.clientHeight * 100))
  }).observe(comments)
  update()
}
