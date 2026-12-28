// Runs inside a drawing's frame, which can reach neither the review page nor
// the network. The page hands it the drawing and hears back what looks wrong,
// for the agent to fix, and which file or line the reviewer clicked on.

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
    if (type === 'marks') setMarks(e.data.marks)
    if (type === 'code') updateCode(e.data)
    if (type === 'land') land(e.data)
    if (type === 'draw') draw(e.data)
  })

  function setTheme(dark) {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    document.getElementById('hljs-light').disabled = dark
    document.getElementById('hljs-dark').disabled = !dark
  }

  function draw({ html, code, marks, dark, files, scroll }) {
    setTheme(dark)
    const range = document.createRange()
    range.selectNodeContents(root)
    // Unlike innerHTML, this tries to run any scripts, so the browser reports blocking them.
    root.append(range.createContextualFragment(html))
    fillCode(code)
    setMarks(marks)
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

  // Shows code that has changed, in place.
  function updateCode({ code, marks }) {
    const hold = holdPlace()
    for (const el of root.querySelectorAll('.mg-code')) {
      const found = code[keyOf(el)]
      if (found) showCode(el, found)
    }
    setMarks(marks)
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
    const row = body && body.getBoundingClientRect().top < top ? below(body.querySelectorAll('tr')) : null
    const textsOf = () => [...body.querySelectorAll('tr')].map((row) => row.textContent)
    const before = row && textsOf()
    const at = row && [...body.querySelectorAll('tr')].indexOf(row)
    const fixed = row ?? below(root.querySelectorAll(':scope > *')) ?? root
    const offset = fixed.getBoundingClientRect().top

    // The line's new place, counted from whichever end of the code hasn't changed.
    const newRow = () => {
      const after = textsOf()
      const same = before.findIndex((text, i) => text !== after[i])
      const index = same === -1 || at < same ? at : at + after.length - before.length
      return body.querySelectorAll('tr')[Math.min(Math.max(index, 0), after.length - 1)]
    }
    return () => scrollBy({ top: (row ? newRow() : fixed).getBoundingClientRect().top - offset, behavior: 'instant' })
  }

  function part(className) {
    const el = document.createElement('div')
    el.className = className
    return el
  }

  const lineOf = (row) => Number(row.querySelector('.line-num2')?.textContent)

  // The lines the agent wants looked at.
  function markRows(body, marks) {
    for (const row of body.querySelectorAll('tr')) {
      const line = lineOf(row)
      if (line && marks.some(([from, to]) => from <= line && line <= to)) row.classList.add('mg-marked')
    }
  }

  // A line can be in more than one piece of code.
  function rowsAt(source, line) {
    return [...root.querySelectorAll('.mg-code-rows')].filter((body) => body.dataset.of === source)
      .flatMap((body) => [...body.querySelectorAll('tr')].filter((row) => lineOf(row) === line))
  }

  // A thread is a bubble at the end of its line, as in the diff when comments
  // are minimized; a line being commented on has a bar.
  function setMarks(marks) {
    for (const el of root.querySelectorAll('.mg-code-rows .mg-bubble')) el.remove()
    for (const row of root.querySelectorAll('.mg-commenting')) row.classList.remove('mg-commenting')
    for (const { source, line, id, html } of marks) {
      for (const row of rowsAt(source, line)) {
        if (!id) {
          row.classList.add('mg-commenting')
          continue
        }
        const bubble = document.createElement('button')
        bubble.className = 'mg-bubble'
        bubble.title = 'Show conversation'
        bubble.innerHTML = html
        bubble.addEventListener('click', () => post({ type: 'thread', id }))
        row.querySelector('.d2h-code-line').append(bubble)
      }
    }
  }

  function land({ source, line }) {
    const [row] = rowsAt(source, line)
    if (!row) return
    row.scrollIntoView({ block: 'center' })
    row.classList.add('mg-landed')
    row.addEventListener('animationend', () => row.classList.remove('mg-landed'), { once: true })
  }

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
    const number = e.target.closest?.('.mg-code-rows .d2h-code-linenumber')
    if (number) {
      const line = lineOf(number.closest('tr'))
      if (line) post({ type: 'comment', source: number.closest('.mg-code-rows').dataset.of, line })
      return
    }
    const link = e.target.closest?.('[data-file][role="link"], a[href]')
    if (!link || link.getAttribute('href')?.startsWith('#') || getSelection().type === 'Range') return
    // Followed here, a link to a site would replace the drawing.
    e.preventDefault()
    if (link.dataset.file) post({ type: 'open', ...target(link) })
    else post({ type: 'visit', url: link.href })
  }
  root.addEventListener('click', open)
  root.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(e) })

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
