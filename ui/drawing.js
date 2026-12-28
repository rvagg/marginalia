// Runs inside a drawing's frame, which can reach neither the review page nor
// the network. The page hands it the drawing and hears back what looks wrong,
// for the agent to fix, and what the reviewer clicks on and types.

import { markCommenting, pickLines } from './pick-lines.js'

(() => {
  'use strict'

  // Time for the browser to say what it blocked.
  const SETTLE_MS = 50
  // Narrower than this share of its natural width, an SVG scrolls: smaller text can't be read.
  const MIN_SCALE = 0.75
  // Overlaps up to this many pixels are rounding and font differences.
  const SLACK = 2
  // Empty space below a drawing, in its own units, that looks like a mistake.
  const MAX_EMPTY = 40

  const root = document.getElementById('drawing')
  const post = (msg) => parent.postMessage(msg, '*')
  const errors = new Set()
  let files = new Set()

  document.addEventListener('securitypolicyviolation', (e) => {
    errors.add(e.effectiveDirective.startsWith('script-src')
      ? "Blocked: a script. A drawing can't run any, so write what it would have made."
      : `Blocked: ${e.blockedURI} (${e.effectiveDirective}). A drawing can't load or send anything.`)
  })

  window.addEventListener('message', (e) => {
    if (e.source !== parent) return
    const { type } = e.data
    if (type === 'theme') setTheme(e.data.dark)
    if (type === 'files') setFiles(e.data.files)
    if (type === 'update') update(e.data)
    if (type === 'write') write(e.data.id)
    if (type === 'land') land(e.data)
    if (type === 'draw') draw(e.data)
  })

  function setTheme(dark) {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    document.getElementById('hljs-light').disabled = dark
    document.getElementById('hljs-dark').disabled = !dark
  }

  function draw({ html, code, dark, files, scroll }) {
    setTheme(dark)
    const range = document.createRange()
    range.selectNodeContents(root)
    // Unlike innerHTML, this tries to run any scripts, so the browser reports blocking them.
    root.append(range.createContextualFragment(html))
    fillCode(code)
    sizeDrawings()
    for (const code of root.querySelectorAll('td code')) breakAtSlashes(code)
    setFiles(files)
    window.addEventListener('scroll', () => post({ type: 'scroll', top: scrollY }), { passive: true })
    setTimeout(() => whenSized(() => {
      // The previous version stays on show until now, so this isn't seen.
      scrollTo(0, scroll)
      post({ type: 'drawn', width: document.documentElement.clientWidth, problems: [...errors, ...checkLayout()] })
    }), SETTLE_MS)
  }

  // In a background tab the browser may not size the frame until the tab is looked at.
  function whenSized(measure) {
    if (document.documentElement.clientWidth) measure()
    else window.addEventListener('resize', () => whenSized(measure), { once: true })
  }

  const drawings = () => [...root.querySelectorAll('svg')].filter((svg) => !svg.parentElement.closest('svg'))

  // One unit of an SVG is one pixel, so its text matches the text around it.
  function sizeDrawings() {
    for (const svg of drawings()) {
      const { width } = svg.viewBox.baseVal
      const given = svg.getAttribute('width')
      if (!width || (given && !given.endsWith('%'))) continue
      svg.removeAttribute('height')
      svg.setAttribute('width', width)
      svg.style.minWidth = `${width * MIN_SCALE}px`
    }
  }

  // Lets a path wrap in a narrow column, a directory at a time.
  function breakAtSlashes(code) {
    if (code.children.length) return
    const parts = code.textContent.split(/(?<=\/)/)
    code.replaceChildren(...parts.flatMap((part, i) => i ? [document.createElement('wbr'), part] : [part]))
  }

  // --- Code ---

  // As excerptKey in src/code.ts.
  const keyOf = ({ dataset: { code, ref = null, mark = null } }) => JSON.stringify([code, ref, mark])

  // Puts the lines each data-code asks for under a header naming them. What
  // the agent wrote inside the element goes between, as a note.
  function fillCode(code) {
    for (const el of root.querySelectorAll('[data-code]')) {
      const found = code[keyOf(el)]
      if (!found) {
        errors.add(`data-code="${el.dataset.code}" has no code: put the attribute's value in quotes.`)
        continue
      }
      const note = part('mg-code-note')
      note.append(...el.childNodes)
      el.classList.add('mg-code')
      el.append(part('mg-code-header'), ...(note.textContent.trim() ? [note] : []), part('mg-code-rows'))
      showCode(el, found)
    }
  }

  function showCode(el, { source, file, range: [from, to], marks, rows, live, version }) {
    const name = document.createElement('code')
    name.textContent = file
    // Only the working tree's lines are numbered as in the diff.
    name.dataset.file = live ? `${file}:${from}` : file
    const [header, body] = [el.querySelector('.mg-code-header'), el.querySelector('.mg-code-rows')]
    header.replaceChildren(name, from === to ? `Line ${from}` : `Lines ${from} to ${to}`)
    el.classList.toggle('mg-fixed', Boolean(version))
    if (version) {
      const label = document.createElement('span')
      label.className = 'mg-label'
      Object.assign(label, version)
      header.append(label)
    }
    body.innerHTML = rows
    body.dataset.of = source
    markRows(body, marks)
  }

  // Shows the code that has changed, in place, and the comments as they are.
  function update({ code, comments, offline }) {
    const changed = [...root.querySelectorAll('.mg-code')].filter((el) => code[keyOf(el)])
    const hold = changed.length ? holdPlace() : () => {}
    // New code takes the box out of the page, and with it the caret.
    const typing = document.activeElement
    for (const el of changed) showCode(el, code[keyOf(el)])
    document.body.classList.toggle('mg-offline', offline)
    showComments(comments, typing)
    markLinks()
    hold()
  }

  // Returns what keeps the reader's place through a change: the line at the top
  // of the window, or outside any code the element there.
  function holdPlace() {
    if (!scrollY) return () => {}
    const top = Math.max(0, ...[...root.querySelectorAll('.mg-code-header')].map((el) => el.getBoundingClientRect())
      .filter((at) => at.top <= 0).map((at) => at.bottom))
    const below = (els) => [...els].find((el) => el.getBoundingClientRect().bottom > top)
    const body = below(root.querySelectorAll('.mg-code-rows'))
    const row = body && body.getBoundingClientRect().top < top ? below(rowsOf(body)) : null
    const textsOf = () => rowsOf(body).map((row) => row.querySelector('.d2h-code-line-ctn').textContent)
    const before = row && textsOf()
    const at = row && rowsOf(body).indexOf(row)
    const fixed = row ?? below(root.querySelectorAll(':scope > *')) ?? root
    const offset = fixed.getBoundingClientRect().top

    // The line's new place, counted from whichever end of the code hasn't changed.
    const newRow = () => {
      const after = textsOf()
      const same = before.findIndex((text, i) => text !== after[i])
      const index = same === -1 || at < same ? at : at + after.length - before.length
      return rowsOf(body)[Math.min(Math.max(index, 0), after.length - 1)]
    }
    return () => scrollBy({ top: (row ? newRow() : fixed).getBoundingClientRect().top - offset, behavior: 'instant' })
  }

  function part(className) {
    const el = document.createElement('div')
    el.className = className
    return el
  }

  // The lines of a piece of code, without the comments between them.
  const rowsOf = (body) => [...body.querySelectorAll('.d2h-diff-tbody > tr:not(.mg-comment-row)')]

  const lineOf = (row) => Number(row.querySelector('.line-num2')?.textContent)

  // As ui/expand.js names it: a deleted line has only an old number.
  function nameOf(row) {
    const line = lineOf(row)
    const old = line ? null : Number(row.querySelector('.line-num1')?.textContent)
    return line ? `R${line}` : old ? `L${old}` : null
  }

  // The lines the agent wants looked at.
  function markRows(body, marks) {
    for (const row of rowsOf(body)) {
      const line = lineOf(row)
      if (line && marks.some(([from, to]) => from <= line && line <= to)) row.classList.add('mg-marked')
    }
  }

  const codeBlocks = () => [...root.querySelectorAll('.mg-code-rows')]

  // The rows from one to another, in each piece of code that shows the last. The first may be above it.
  function rowsAt(source, first, last) {
    return codeBlocks().filter((body) => body.dataset.of === source).flatMap((body) => {
      const rows = rowsOf(body)
      const [start, end] = [first, last].map((name) => rows.findIndex((row) => nameOf(row) === name))
      return end === -1 ? [] : [rows.slice(Math.max(start, 0), end + 1)]
    })
  }

  function land({ source, name }) {
    const [[row] = []] = rowsAt(source, name, name)
    if (!row) return
    row.scrollIntoView({ block: 'center' })
    row.classList.add('mg-landed')
    row.addEventListener('animationend', () => row.classList.remove('mg-landed'), { once: true })
  }

  // --- Comments ---

  // The page draws each thread, and each box for a new one, and this shows a
  // copy under its line. What the reviewer presses and types in a copy goes back
  // to the page, which does the same to its own and sends what that changed.

  // Copy's row -> { id, html, range }: range is the lines of a comment on several.
  // The agent's HTML can't pass for one.
  const cards = new Map()
  // The copy last pressed in: a line shown twice has its comments twice.
  let pressed = null
  // Takes away the bar beside the range of the thread under the pointer.
  let unmark = () => {}

  const numberAt = (el) => el.closest?.('.mg-code-rows .d2h-code-linenumber')
  const cardAt = (el) => cards.get(el.closest?.('.mg-comment-row'))
  const textBoxes = (id) => [...cards].filter(([, card]) => card.id === id).flatMap(([row]) => row.querySelector('textarea') ?? [])

  function showComments(comments, typing) {
    for (const el of root.querySelectorAll('.mg-code-rows .mg-bubble')) el.remove()
    for (const row of root.querySelectorAll('.mg-commenting')) row.classList.remove('mg-commenting')
    const old = new Map(cards)
    cards.clear()
    for (const comment of comments) {
      const isBox = comment.block !== undefined
      if (isBox && textBoxes(comment.id).length) continue
      for (const lines of placesFor(comment)) {
        const line = lines.at(-1)
        if (comment.bubble) addBubble(line, comment)
        if (isBox && comment.lines) markCommenting(lines)
        if (comment.card === null) continue
        const [row, card] = [...old].find(([, { id }]) => id === comment.id) ?? [commentRow(), {}]
        old.delete(row)
        const [first, last] = comment.lines ?? []
        cards.set(row, { id: comment.id, html: comment.card, range: first === last ? [] : lines })
        placeCard(row, line, comment.lines === null)
        fillCard(row, comment, card.html, typing)
      }
    }
    for (const row of old.keys()) row.remove()
    if (old.size) unmark()
  }

  // The lines of a comment, wherever they show: for a box, only in the piece of
  // code it was opened in, and the first line there if its own have changed.
  function placesFor({ source, lines, block }) {
    if (block === undefined) return rowsAt(source, ...lines)
    const places = lines ? rowsAt(source, ...lines)
      : codeBlocks().filter((body) => body.dataset.of === source).map((body) => rowsOf(body).slice(0, 1))
    const place = places.find(([row]) => codeBlocks()[block]?.contains(row)) ?? places[0]
    return place ? [place] : []
  }

  function addBubble(line, { id, bubble }) {
    const at = line.querySelector('.d2h-code-line')
    at.insertAdjacentHTML('beforeend', bubble)
    at.lastChild.addEventListener('click', () => post({ type: 'toggle', id }))
  }

  function commentRow() {
    const row = document.createElement('tr')
    row.className = 'mg-comment-row'
    row.append(document.createElement('td'), document.createElement('td'))
    row.addEventListener('mouseenter', () => { unmark = markCommenting(cards.get(row).range, 'mg-in-range') })
    row.addEventListener('mouseleave', () => unmark())
    return row
  }

  // Leaves a card that's already in place, as moving it would lose the caret.
  function placeCard(row, line, above) {
    const kind = above ? null : ['ins', 'del'].find((kind) => line.querySelector(`.d2h-code-linenumber.d2h-${kind}`))
    row.firstChild.className = 'mg-row-gutter' + (kind ? ` mg-row-gutter-${kind}` : '')
    let last = above ? line.previousElementSibling : line
    while (!above && cards.has(last.nextElementSibling) && last.nextElementSibling !== row) last = last.nextElementSibling
    if (above ? last !== row : last.nextElementSibling !== row) above ? line.before(row) : last.after(row)
  }

  function fillCard(row, { card, text, caret }, shown, typing) {
    const cell = row.lastChild
    const old = cell.querySelector('textarea')
    if (card !== shown) {
      const next = document.createElement('td')
      next.innerHTML = card
      patchChildren(cell, next)
    }
    const box = cell.querySelector('textarea')
    // What's being typed is newer here than on the page.
    if (!box || box === document.activeElement) return
    const resume = old !== null && old === typing
    if (resume) {
      text = old.value
      caret = [old.selectionStart, old.selectionEnd]
    }
    if (box.value !== text) box.value = text
    if (box !== old || resume) box.setSelectionRange(...caret)
    if (resume) box.focus({ preventScroll: true })
  }

  // Changes only what differs, so that a box keeps its undo history and selected
  // text stays selected when a message arrives or its time changes.
  function patch(el, next) {
    if (el.isEqualNode(next)) return
    if (el.nodeName !== next.nodeName) {
      el.replaceWith(next)
    } else if (el.nodeType !== Node.ELEMENT_NODE) {
      el.data = next.data
    } else {
      for (const { name } of [...el.attributes]) if (!next.hasAttribute(name)) el.removeAttribute(name)
      for (const { name, value } of next.attributes) if (el.getAttribute(name) !== value) el.setAttribute(name, value)
      patchChildren(el, next)
    }
  }

  function patchChildren(el, next) {
    const now = [...el.childNodes]
    const then = [...next.childNodes]
    // What's the same at the end stays there, as a reply's box does below a new message.
    let end = null
    while (now.length && then.length && now.at(-1).isEqualNode(then.at(-1))) {
      end = now.pop()
      then.pop()
    }
    for (const [i, node] of then.entries()) {
      if (now[i]) patch(now[i], node)
      else el.insertBefore(node, end)
    }
    for (const node of now.slice(then.length)) node.remove()
  }

  function write(id) {
    const boxes = textBoxes(id)
    const box = boxes.find((box) => pressed?.contains(box)) ?? boxes[0]
    box?.focus()
  }

  // Handles a press in a comment; returns whether it was one.
  function press(e) {
    const card = cardAt(e.target)
    if (!card) return false
    const button = e.target.closest('[data-action], [data-drawing]')
    if (!button) return e.target.closest('a[href]') === null
    const { action, drawing } = button.dataset
    if (drawing) post({ type: 'drawing', id: drawing })
    else post({ type: 'press', id: card.id, action })
    pressed = e.target.closest('.mg-comment-row')
    return true
  }

  for (const type of ['input', 'keyup', 'mouseup', 'select']) {
    root.addEventListener(type, ({ target }) => {
      const card = target.matches('textarea') && cardAt(target)
      if (!card) return
      for (const box of textBoxes(card.id)) if (box !== target) box.value = target.value
      post({ type: 'type', id: card.id, text: target.value, caret: [target.selectionStart, target.selectionEnd] })
    })
  }

  root.addEventListener('keydown', (e) => {
    const card = e.target.matches('textarea') && cardAt(e.target)
    const sends = e.key === 'Enter' && (e.ctrlKey || e.metaKey)
    if (!card || !(sends || e.key === 'Escape')) return
    e.preventDefault()
    post({ type: 'key', id: card.id, key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey })
  })

  root.addEventListener('focusin', ({ target }) => post({ type: 'writing', id: (target.matches('textarea') && cardAt(target)?.id) || null }))
  root.addEventListener('focusout', () => post({ type: 'writing', id: null }))

  root.addEventListener('pointerdown', (e) => {
    const number = numberAt(e.target)
    if (!number || !nameOf(number.closest('tr'))) return
    const body = number.closest('.mg-code-rows')
    pickLines(e, number, (rows) => {
      const lines = [rows[0], rows.at(-1)].map(nameOf)
      post({ type: 'comment', source: body.dataset.of, lines, block: codeBlocks().indexOf(body) })
    })
  })

  // --- Links to files ---

  // data-file holds a path, or a path and line such as src/http.ts:169.
  function target(el) {
    const [, file, line] = /^(.*?)(?::(\d+))?$/.exec(el.dataset.file)
    return { file, line: line ? Number(line) : null }
  }

  function setFiles(paths) {
    files = new Set(paths)
    markLinks()
  }

  // Only a file in the diff can be opened, so only those look and act like links.
  function markLinks() {
    for (const el of root.querySelectorAll('[data-file]')) {
      if (files.has(target(el).file)) {
        el.setAttribute('role', 'link')
        el.tabIndex = 0
      } else {
        el.removeAttribute('role')
        el.removeAttribute('tabindex')
      }
    }
  }

  function open(e) {
    if (press(e) || numberAt(e.target)) return
    const link = e.target.closest?.('[data-file][role="link"], a[href]')
    if (!link || link.getAttribute('href')?.startsWith('#') || getSelection().type === 'Range') return
    // Followed here, a link to a site would replace the drawing.
    e.preventDefault()
    if (link.dataset.file) post({ type: 'open', ...target(link) })
    else post({ type: 'visit', url: link.href })
  }
  root.addEventListener('click', open)
  root.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !cardAt(e.target)) open(e) })

  // --- What looks wrong ---

  const quote = (el) => `"${el.textContent.trim().replace(/\s+/g, ' ').slice(0, 60)}"`

  // The drawing shows once it has reported, so a check that fails must not stop the report.
  function checkLayout() {
    try {
      return layoutProblems()
    } catch (err) {
      return [`The layout couldn't be checked: ${err.message}`]
    }
  }

  function layoutProblems() {
    const problems = drawings().flatMap(svgProblems)
    for (const el of root.querySelectorAll('*:not(svg, svg *, .mg-code-rows *)')) {
      if (el.scrollWidth > el.clientWidth + SLACK && ['hidden', 'clip'].includes(getComputedStyle(el).overflowX)) problems.push(`${quote(el)} is cut off.`)
    }
    const { scrollWidth, clientWidth } = document.documentElement
    if (scrollWidth > clientWidth + SLACK) problems.push(`It is ${scrollWidth - clientWidth}px wider than the page, so it scrolls sideways.`)
    if (!root.innerText.trim() && !root.querySelector('svg, canvas, img')) problems.push('Nothing was drawn.')
    return problems
  }

  // Distances are in the SVG's own units, which are what the agent will change.
  function svgProblems(svg) {
    const problems = []
    const edge = svg.getBoundingClientRect()
    const scale = edge.width / (svg.viewBox.baseVal.width || edge.width)
    const units = (pixels) => Math.ceil(pixels / scale)
    const measure = (selector) => [...svg.querySelectorAll(selector)]
      .map((el) => ({ el, at: el.getBoundingClientRect() }))
      .filter(({ at }) => at.width && at.height)
    const outside = (inner, outer) => Math.max(outer.left - inner.left, inner.right - outer.right, outer.top - inner.top, inner.bottom - outer.bottom)
    const holds = (outer, x, y) => outer.left <= x && x <= outer.right && outer.top <= y && y <= outer.bottom

    const { y, height } = svg.viewBox.baseVal
    const drawn = svg.getBBox()
    const empty = Math.floor(y + height - drawn.y - drawn.height)
    if (height && empty > MAX_EMPTY) problems.push(`The viewBox has ${empty} empty below the last thing drawn.`)

    const texts = measure('text')
    const lines = [...svg.querySelectorAll('.line, .plot, :is(.line, .plot) *, line, polyline')]
      .filter((el) => el instanceof SVGGeometryElement).map((el) => ({ el, points: pointsOn(el) }))
    const boxes = measure('rect').sort((a, b) => a.at.width * a.at.height - b.at.width * b.at.height)
    for (const [i, { el, at }] of texts.entries()) {
      const cut = outside(at, edge)
      const box = boxes.find((box) => holds(box.at, (at.left + at.right) / 2, (at.top + at.bottom) / 2))
      const over = box ? outside(at, box.at) : 0
      if (cut > SLACK) problems.push(`${quote(el)} goes ${units(cut)} past the edge of the viewBox.`)
      else if (over > SLACK) problems.push(`${quote(el)} goes ${units(over)} past the edge of its box.`)
      if (lines.some((line) => crosses(line, at) && !hides(box?.el, line.el))) problems.push(`A line runs through ${quote(el)}.`)
      for (const other of texts.slice(i + 1)) {
        const across = Math.min(at.right, other.at.right) - Math.max(at.left, other.at.left)
        const down = Math.min(at.bottom, other.at.bottom) - Math.max(at.top, other.at.top)
        if (across > SLACK && down > SLACK * 2) problems.push(`${quote(el)} and ${quote(other.el)} overlap.`)
      }
    }
    return problems
  }

  // Points along a line, close enough together that one falls in any text it crosses.
  function pointsOn(line) {
    const step = 4
    const toPage = line.getScreenCTM()
    const count = Math.min(Math.ceil(line.getTotalLength() / step), 2000)
    return Array.from({ length: count + 1 }, (_, i) => line.getPointAtLength(i * step).matrixTransform(toPage))
  }

  // A text's box has room above and below its letters, where a line does no harm.
  function crosses({ points }, { left, right, top, bottom }) {
    const spare = (bottom - top) / 4
    return points.some(({ x, y }) => x > left && x < right && y > top + spare && y < bottom - spare)
  }

  // Whether a filled box was drawn over a line, as behind a label.
  function hides(box, line) {
    return Boolean(box) && getComputedStyle(box).fill !== 'none' && Boolean(line.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING)
  }

  post({ type: 'ready' })
})()
