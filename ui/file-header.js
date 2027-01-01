// What the page adds to the header that diff2html draws for a file.

import { copyToClipboard, iconButton } from './dom.js'
import { ICON_CHECKBOX, ICON_CHEVRON, ICON_COMMENT, ICON_COPY, ICON_SQUARE } from './icons.js'

/**
 * @param {HTMLElement} wrapper the file, with its lines
 * @param {object} options
 * @param {string} options.path
 * @param {{ from: string, to: string } | null} options.mode
 * @param {boolean} options.viewed
 * @param {boolean} options.collapsed
 * @param {(viewed: boolean) => void} options.onViewed
 * @param {(collapsed: boolean) => void} options.onCollapsed
 * @param {(firstRow: HTMLElement) => void} options.onComment called with the file's first line
 * @returns {(collapsed: boolean) => void} closes the file, or opens it
 */
export function buildFileHeader(wrapper, { path, mode, viewed, collapsed, onViewed, onCollapsed, onComment }) {
  const header = wrapper.querySelector('.d2h-file-name-wrapper')
  if (mode) showModeChange(wrapper, header, mode)

  function setCollapsed(collapsed) {
    wrapper.classList.toggle('mg-collapsed', collapsed)
    chevron.setAttribute('aria-expanded', String(!collapsed))
    onCollapsed(collapsed)
  }

  const chevron = iconButton('mg-chevron', ICON_CHEVRON, 'Collapse file', () => {
    setCollapsed(!wrapper.classList.contains('mg-collapsed'))
  })

  const copyBtn = iconButton('mg-copy-path', ICON_COPY, 'Copy file path', () => {
    copyToClipboard(path).then(() => {
      copyBtn.classList.add('mg-copied')
      setTimeout(() => copyBtn.classList.remove('mg-copied'), 1500)
    })
  })

  const viewedBtn = document.createElement('button')
  viewedBtn.type = 'button'
  viewedBtn.className = 'mg-viewed-toggle'
  // Narrow layouts hide the text, which would leave the button unnamed.
  viewedBtn.setAttribute('aria-label', 'Viewed')
  const showViewed = () => {
    viewedBtn.classList.toggle('viewed', viewed)
    viewedBtn.setAttribute('aria-pressed', String(viewed))
    viewedBtn.innerHTML = (viewed ? ICON_CHECKBOX : ICON_SQUARE) + '<span>Viewed</span>'
  }
  viewedBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    viewed = !viewed
    onViewed(viewed)
    showViewed()
    setCollapsed(viewed)
    if (viewed) wrapper.scrollIntoView({ block: 'start', behavior: 'instant' })
  })

  const commentBtn = iconButton('mg-file-comment', ICON_COMMENT, 'Comment on file', () => {
    const firstRow = wrapper.querySelector('.d2h-diff-tbody > tr:not(.mg-comment-row)')
    if (!firstRow) return
    setCollapsed(false)
    onComment(firstRow)
  })

  header.prepend(chevron)
  header.querySelector('.d2h-file-name').after(copyBtn)
  header.append(diffStat(wrapper), viewedBtn, commentBtn)
  showViewed()
  setCollapsed(collapsed)
  return setCollapsed
}

// A diff header's mode lines can't be mistaken for content, which starts
// with a space, + or -.
export function modeChange(chunk) {
  const from = chunk.match(/^old mode (\d+)$/m)?.[1]
  const to = chunk.match(/^new mode (\d+)$/m)?.[1]
  return from && to ? { from, to } : null
}

function showModeChange(wrapper, header, { from, to }) {
  const label = document.createElement('span')
  label.className = 'mg-file-mode'
  label.title = 'File mode changed'
  label.textContent = `${from} \u2192 ${to}`
  header.querySelector('.d2h-file-name').after(label)
  const empty = wrapper.querySelector('.d2h-info .d2h-code-line')
  if (empty?.textContent.trim() === 'File without changes') empty.textContent = 'File mode changed'
}

// GitHub's five-square summary: each colour gets its floor share of five.
function diffStat(wrapper) {
  const adds = wrapper.querySelectorAll('td.d2h-ins:not(.d2h-code-linenumber)').length
  const dels = wrapper.querySelectorAll('td.d2h-del:not(.d2h-code-linenumber)').length
  const stat = document.createElement('span')
  stat.className = 'mg-diffstat'
  const total = adds + dels
  if (total === 0) return stat
  const green = Math.floor(5 * adds / total)
  const red = Math.floor(5 * dels / total)
  const squares = ['add', 'del', 'neutral'].flatMap((k, i) => Array([green, red, 5 - green - red][i]).fill(k))
  stat.title = `${adds} addition${adds === 1 ? '' : 's'} & ${dels} deletion${dels === 1 ? '' : 's'}`
  stat.innerHTML = `<span class="mg-diffstat-add">+${adds}</span><span class="mg-diffstat-del">-${dels}</span>` +
    `<span class="mg-diffstat-bar">${squares.map((k) => `<span class="mg-diffstat-${k}-square"></span>`).join('')}</span>`
  return stat
}
