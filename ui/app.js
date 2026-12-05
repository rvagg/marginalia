import { createAnchor, locateAnchor } from './anchor.js'
import { sortFileDiffs } from './file-order.js'

(function () {
  'use strict'

  // --- Icons ---
  const ICON_COMMENT = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M1 2.75C1 1.784 1.784 1 2.75 1h10.5c.966 0 1.75.784 1.75 1.75v7.5A1.75 1.75 0 0 1 13.25 12H9.06l-2.573 2.573A1.458 1.458 0 0 1 4 13.543V12H2.75A1.75 1.75 0 0 1 1 10.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h4.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z"></path></svg>'
  const ICON_CHEVRON = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M12.78 5.22a.749.749 0 0 1 0 1.06l-4.25 4.25a.749.749 0 0 1-1.06 0L3.22 6.28a.749.749 0 1 1 1.06-1.06L8 8.939l3.72-3.719a.749.749 0 0 1 1.06 0Z"/></svg>'
  const ICON_SQUARE = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M2.5 2.75C2.5 2.61193 2.61193 2.5 2.75 2.5H13.25C13.3881 2.5 13.5 2.61193 13.5 2.75V13.25C13.5 13.3881 13.3881 13.5 13.25 13.5H2.75C2.61193 13.5 2.5 13.3881 2.5 13.25V2.75ZM2.75 1C1.7835 1 1 1.7835 1 2.75V13.25C1 14.2165 1.7835 15 2.75 15H13.25C14.2165 15 15 14.2165 15 13.25V2.75C15 1.7835 14.2165 1 13.25 1H2.75Z"/></svg>'
  const ICON_CHECKBOX = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M2.75 1h10.5c.967 0 1.75.783 1.75 1.75v10.5A1.75 1.75 0 0 1 13.25 15H2.75A1.75 1.75 0 0 1 1 13.25V2.75C1 1.783 1.783 1 2.75 1Zm9.03 5.28a.749.749 0 1 0-1.06-1.06L6.75 9.189 5.28 7.72a.749.749 0 1 0-1.06 1.06l2 2a.749.749 0 0 0 1.06 0Z"/></svg>'
  const ICON_COPY = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M0 6.75C0 5.784.784 5 1.75 5h1.5a.75.75 0 0 1 0 1.5h-1.5a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-1.5a.75.75 0 0 1 1.5 0v1.5A1.75 1.75 0 0 1 9.25 16h-7.5A1.75 1.75 0 0 1 0 14.25Z"></path><path d="M5 1.75C5 .784 5.784 0 6.75 0h7.5C15.216 0 16 .784 16 1.75v7.5A1.75 1.75 0 0 1 14.25 11h-7.5A1.75 1.75 0 0 1 5 9.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z"></path></svg>'

  // --- Theme ---

  const themeToggle = document.getElementById('theme-toggle')
  const hljsLight = document.getElementById('hljs-light')
  const hljsDark = document.getElementById('hljs-dark')

  function applyTheme(dark) {
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light')
    themeToggle.textContent = dark ? '\u2600' : '\u263E'
    themeToggle.title = dark ? 'Switch to light mode' : 'Switch to dark mode'
    hljsLight.disabled = dark
    hljsDark.disabled = !dark
  }

  const savedTheme = localStorage.getItem('marginalia-theme')
  const prefersDark = savedTheme === 'dark' || (!savedTheme && window.matchMedia('(prefers-color-scheme: dark)').matches)
  applyTheme(prefersDark)

  themeToggle.addEventListener('click', () => {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark'
    applyTheme(!isDark)
    localStorage.setItem('marginalia-theme', !isDark ? 'dark' : 'light')
  })

  // --- State ---
  // thread_id -> { file, target, messages, el, outdated, resolved, collapsed, reply }
  const threads = {}
  const viewedFiles = {} // filename -> diff hash (to detect changes)
  const collapsedFiles = {}
  let pendingPermission = null
  let chatExpanded = false
  let agentName = 'agent'

  // --- Elements ---
  const filenav = document.getElementById('filenav')
  const fileCountEl = document.getElementById('file-count')
  const diffContainer = document.getElementById('diff-container')
  const loadingState = document.getElementById('loading-state')
  const emptyState = document.getElementById('empty-state')
  const projectDirEl = document.getElementById('project-dir')
  const statusEl = document.getElementById('status')
  const permissionBar = document.getElementById('permission-bar')
  const permissionText = document.getElementById('permission-text')
  const permissionApprove = document.getElementById('permission-approve')
  const permissionDeny = document.getElementById('permission-deny')
  const chatToggle = document.getElementById('chat-toggle')
  const chatIndicator = document.getElementById('chat-indicator')
  const chatHistory = document.getElementById('chat-history')
  const generalInput = document.getElementById('general-input')
  const generalSend = document.getElementById('general-send')
  const baseInput = document.getElementById('base-input')
  const baseSuggestions = document.getElementById('base-suggestions')
  const basePick = document.getElementById('base-pick')

  // --- Context snippets ---

  const contextContainer = document.createElement('div')
  contextContainer.id = 'context-snippets'
  diffContainer.parentNode.insertBefore(contextContainer, diffContainer)

  function addContextSnippet(msg) {
    const snippet = document.createElement('div')
    snippet.className = 'context-snippet'
    const header = `<div class="context-snippet-header">` +
      `<span class="context-snippet-file">${escapeHtml(msg.file)}:${msg.startLine}-${msg.endLine}</span>` +
      (msg.label ? `<span class="context-snippet-label">${escapeHtml(msg.label)}</span>` : '') +
      `<button class="comment-dismiss" title="Dismiss">&times;</button>` +
      `</div>`
    const lines = msg.lines.split('\n')
    const numbered = lines.map((line, i) =>
      `<span class="context-ln">${msg.startLine + i}</span>${escapeHtml(line)}`
    ).join('\n')
    snippet.innerHTML = header + `<pre class="context-snippet-code"><code>${numbered}</code></pre>`
    snippet.querySelector('.comment-dismiss').addEventListener('click', () => snippet.remove())
    contextContainer.appendChild(snippet)
    snippet.scrollIntoView({ block: 'nearest', behavior: 'instant' })
  }

  // --- File nav ---

  function updateFileCount(n) {
    const expanded = fileCountEl.classList.contains('active')
    const chevron = expanded ? '\u25B4' : '\u25BE'
    fileCountEl.textContent = n + ' file' + (n !== 1 ? 's' : '') + ' ' + chevron
  }

  fileCountEl.addEventListener('click', () => {
    filenav.classList.toggle('hidden')
    fileCountEl.classList.toggle('active')
    const n = filenav.children.length
    updateFileCount(n)
  })

  function updateFilenav(diffText) {
    filenav.innerHTML = ''
    if (!diffText) return
    const chunks = diffText.split(/(?=^diff --git )/m)
    for (const chunk of chunks) {
      const nameMatch = chunk.match(/^diff --git a\/(.+?) b\/(.+)$/m)
      if (!nameMatch) continue
      const file = nameMatch[2]
      const isNew = /^new file mode/m.test(chunk)
      const isDel = /^deleted file mode/m.test(chunk)
      const badge = isNew ? 'added' : isDel ? 'deleted' : 'changed'
      const label = isNew ? 'A' : isDel ? 'D' : 'M'
      const item = document.createElement('div')
      item.className = 'filenav-item' + (viewedFiles[file] ? ' filenav-viewed' : '')
      item.innerHTML = `<span class="filenav-badge filenav-badge-${badge}">${label}</span>${escapeHtml(file)}`
      item.addEventListener('click', () => {
        const wrappers = diffContainer.querySelectorAll('.d2h-file-wrapper')
        for (const w of wrappers) {
          const n = w.querySelector('.d2h-file-name')
          if (n && n.textContent.trim() === file) {
            w.scrollIntoView({ block: 'start', behavior: 'instant' })
            break
          }
        }
      })
      filenav.appendChild(item)
    }
  }

  // --- Diff base ---

  const BASE_TITLE = 'Branch, tag or commit to diff against, from its merge-base with HEAD. Enter to apply, empty for HEAD.'
  let currentBase = null

  function fitBaseInput() {
    const chars = Math.max(4, (baseInput.value || baseInput.placeholder).length)
    baseInput.style.width = `calc(${chars}ch + 14px)`
  }

  function showBase(base) {
    currentBase = base
    baseInput.value = base ?? ''
    baseInput.classList.remove('invalid')
    baseInput.title = BASE_TITLE
    fitBaseInput()
  }

  function showBaseError(error) {
    baseInput.classList.add('invalid')
    baseInput.title = error
  }

  function showBaseSuggestions(suggestions) {
    baseSuggestions.replaceChildren(...suggestions.map(({ ref, label }) => {
      const option = document.createElement('option')
      option.value = ref
      if (label) option.label = label
      return option
    }))
  }

  // Refresh on focus so branches and commits made since load appear.
  baseInput.addEventListener('focus', () => {
    if (!pickPending) send({ type: 'list_bases' })
  })
  // Set by the picker button: open the list once fresh suggestions arrive.
  let pickPending = false

  basePick.addEventListener('click', () => {
    pickPending = true
    send({ type: 'list_bases' })
    baseInput.focus()
  })
  baseInput.addEventListener('input', () => {
    baseInput.classList.remove('invalid')
    baseInput.title = BASE_TITLE
    fitBaseInput()
  })
  baseInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      send({ type: 'set_base', base: baseInput.value.trim() })
    } else if (e.key === 'Escape') {
      showBase(currentBase)
      baseInput.blur()
    }
  })
  showBase(null)

  // --- WebSocket ---

  let ws
  function connect() {
    ws = new WebSocket('ws://' + location.host + '/')
    ws.onopen = () => { statusEl.textContent = 'watching' }
    ws.onclose = () => {
      statusEl.textContent = 'disconnected'
      setTimeout(connect, 2000)
    }
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data)
      switch (msg.type) {
        case 'init':
          projectDirEl.textContent = msg.projectDir
          showBase(msg.base ?? null)
          agentName = typeof msg.agentName === 'string' && msg.agentName ? msg.agentName : 'agent'
          renderDiff(msg.diff)
          loadThreads(msg.threads ?? [])
          break
        case 'diff':
          if ((msg.base ?? null) !== currentBase) showBase(msg.base ?? null)
          renderDiff(msg.diff)
          dismissPermission()
          break
        case 'base_suggestions':
          showBaseSuggestions(msg.suggestions)
          if (pickPending) {
            pickPending = false
            // Browsers without a datalist picker still leave the input focused.
            try { baseInput.showPicker() } catch {}
          }
          break
        case 'base_error':
          showBaseError(msg.error)
          break
        case 'permission_dismiss':
          dismissPermission()
          break
        case 'reply':
          showReply(msg.thread_id, msg.text, msg.ephemeral)
          dismissPermission()
          break
        case 'thread':
          applyThread(msg.thread)
          dismissPermission()
          break
        case 'status':
          statusEl.textContent = msg.text
          dismissPermission()
          break
        case 'permission':
          showPermission(msg)
          break
        case 'context':
          addContextSnippet(msg)
          break
      }
    }
  }
  connect()

  function send(msg) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg))
    }
  }

  // --- Diff Rendering ---

  let lastFileDiffs = {}

  function renderDiff(diffText) {
    loadingState.classList.add('hidden')

    if (!diffText || diffText.trim() === '') {
      heldDrafts = saveOpenInputs().map((draft) => ({ ...draft, focused: false }))
      diffIndex = new Map()
      diffContainer.innerHTML = ''
      diffContainer.appendChild(emptyState)
      emptyState.classList.remove('hidden')
      updateFileCount(0)
      return
    }

    emptyState.classList.add('hidden')
    diffText = sortFileDiffs(diffText)
    const scrollTop = diffContainer.scrollTop

    // Split diff into per-file chunks to detect changes
    const currentFileDiffs = {}
    const chunks = diffText.split(/(?=^diff --git )/m)
    for (const chunk of chunks) {
      const nameMatch = chunk.match(/^diff --git a\/(.+?) b\//)
      if (nameMatch) currentFileDiffs[nameMatch[1]] = chunk
    }

    // Unmark viewed files whose diff content changed
    for (const file of Object.keys(viewedFiles)) {
      if (currentFileDiffs[file] && currentFileDiffs[file] !== lastFileDiffs[file]) {
        delete viewedFiles[file]
        delete collapsedFiles[file]
      }
    }
    lastFileDiffs = currentFileDiffs

    const fileHeaders = Object.keys(currentFileDiffs).length
    updateFileCount(fileHeaders)

    // eslint-disable-next-line no-undef
    const diff2htmlUi = new Diff2HtmlUI(diffContainer, diffText, {
      outputFormat: 'line-by-line',
      drawFileList: false,
      matching: 'lines',
      renderNothingWhenEmpty: false,
      highlight: true
    })
    // Save open comment inputs before re-render destroys the DOM
    const openInputs = saveOpenInputs()

    diff2htmlUi.draw()
    diff2htmlUi.highlightCode()
    groupChangeRuns()
    indexDiff()

    updateFilenav(diffText)
    buildFileHeaders()
    attachGutterHandlers()
    reinjectThreads()
    restoreOpenInputs(openInputs)
    diffContainer.scrollTop = scrollTop
  }

  // file -> { wrapper, left, right }; each side holds line -> text and line -> row.
  let diffIndex = new Map()

  function indexDiff() {
    diffIndex = new Map()
    for (const wrapper of diffContainer.querySelectorAll('.d2h-file-wrapper')) {
      const file = wrapper.querySelector('.d2h-file-name')?.textContent.trim()
      if (!file) continue
      const entry = {
        wrapper,
        left: { texts: new Map(), rows: new Map() },
        right: { texts: new Map(), rows: new Map() }
      }
      for (const row of wrapper.querySelectorAll('tr')) {
        const numEl = row.querySelector('.d2h-code-linenumber')
        if (!numEl) continue
        const text = row.querySelector('.d2h-code-line-ctn')?.textContent ?? ''
        const oldLine = parseInt(numEl.querySelector('.line-num1')?.textContent ?? '', 10)
        const newLine = parseInt(numEl.querySelector('.line-num2')?.textContent ?? '', 10)
        for (const [side, line] of [['left', oldLine], ['right', newLine]]) {
          if (isNaN(line)) continue
          entry[side].texts.set(line, text)
          entry[side].rows.set(line, row)
        }
      }
      diffIndex.set(file, entry)
    }
  }

  // --- Change runs ---

  // Line matching pairs deletions with additions and emits each pair in turn;
  // GitHub lists a run's deletions before its additions, so reorder to match.
  function groupChangeRuns() {
    const kind = (row) => row.querySelector('td.d2h-del:not(.d2h-code-linenumber)') ? 'del'
      : row.querySelector('td.d2h-ins:not(.d2h-code-linenumber)') ? 'ins' : null
    for (const tbody of diffContainer.querySelectorAll('.d2h-diff-tbody')) {
      let run = []
      const flush = (before) => {
        const ordered = [...run.filter(([k]) => k === 'del'), ...run.filter(([k]) => k === 'ins')]
        if (ordered.some(([, row], i) => row !== run[i][1])) {
          for (const [, row] of ordered) tbody.insertBefore(row, before)
        }
        run = []
      }
      for (const row of [...tbody.children]) {
        const k = kind(row)
        if (k) run.push([k, row])
        else if (run.length) flush(row)
      }
      if (run.length) flush(null)
    }
  }

  // --- File headers ---

  function iconButton(className, icon, title, onClick) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'mg-icon-btn ' + className
    btn.innerHTML = icon
    btn.title = title
    btn.setAttribute('aria-label', title)
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      onClick()
    })
    return btn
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

  function buildFileHeaders() {
    for (const wrapper of diffContainer.querySelectorAll('.d2h-file-wrapper')) {
      const fileName = wrapper.querySelector('.d2h-file-name')?.textContent?.trim()
      const header = wrapper.querySelector('.d2h-file-name-wrapper')
      if (!fileName || !header || header.querySelector('.mg-viewed-toggle')) continue

      const setCollapsed = (collapsed) => {
        wrapper.classList.toggle('mg-collapsed', collapsed)
        chevron.setAttribute('aria-expanded', String(!collapsed))
        collapsedFiles[fileName] = collapsed
      }

      const chevron = iconButton('mg-chevron', ICON_CHEVRON, 'Collapse file', () => {
        setCollapsed(!wrapper.classList.contains('mg-collapsed'))
      })

      const copyBtn = iconButton('mg-copy-path', ICON_COPY, 'Copy file path', () => {
        copyToClipboard(fileName).then(() => {
          copyBtn.classList.add('mg-copied')
          setTimeout(() => copyBtn.classList.remove('mg-copied'), 1500)
        })
      })

      const viewedBtn = document.createElement('button')
      viewedBtn.type = 'button'
      viewedBtn.className = 'mg-viewed-toggle'
      const showViewed = (viewed) => {
        viewedBtn.classList.toggle('viewed', viewed)
        viewedBtn.setAttribute('aria-pressed', String(viewed))
        viewedBtn.innerHTML = (viewed ? ICON_CHECKBOX : ICON_SQUARE) + '<span>Viewed</span>'
      }
      viewedBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        const viewed = !viewedFiles[fileName]
        if (viewed) viewedFiles[fileName] = true
        else delete viewedFiles[fileName]
        showViewed(viewed)
        setCollapsed(viewed)
        if (viewed) wrapper.scrollIntoView({ block: 'start', behavior: 'instant' })
      })

      const commentBtn = iconButton('mg-file-comment', ICON_COMMENT, 'Comment on file', () => {
        const diffBody = wrapper.querySelector('.d2h-diff-tbody')
        const firstRow = diffBody?.querySelector('tr')
        if (!firstRow) return
        if (firstRow.previousElementSibling?.classList.contains('comment-input-row')) return
        setCollapsed(false)
        openFileCommentInput(diffBody, firstRow, fileName)
      })

      header.prepend(chevron)
      header.querySelector('.d2h-file-name').after(copyBtn)
      header.append(diffStat(wrapper), viewedBtn, commentBtn)
      showViewed(Boolean(viewedFiles[fileName]))
      setCollapsed(Boolean(collapsedFiles[fileName] ?? viewedFiles[fileName]))
    }
  }

  // --- Comment input persistence across re-renders ---

  // Comment input rows -> { file, target, textarea }; target is null on a file comment.
  const commentInputs = new WeakMap()
  // Drafts whose file left the diff, restored when it returns.
  let heldDrafts = []

  function saveOpenInputs() {
    const inputs = heldDrafts
    heldDrafts = []
    diffContainer.querySelectorAll('.comment-input-row').forEach((row) => {
      const input = commentInputs.get(row)
      if (!input) return
      const { textarea } = input
      inputs.push({
        file: input.file,
        target: input.target,
        text: textarea.value,
        focused: document.activeElement === textarea,
        selection: [textarea.selectionStart, textarea.selectionEnd]
      })
    })
    return inputs
  }

  function restoreOpenInputs(inputs) {
    for (const draft of inputs) {
      const { file, target, text, focused, selection } = draft
      const row = target && placeTarget(file, target)
      const top = row ? null : fileTopRow(file)
      if (!row && !top) {
        heldDrafts.push({ ...draft, focused: false })
        continue
      }
      const inputRow = createCommentInputRow(file, target)
      if (row) {
        inputRow.tintFrom(row)
        row.after(inputRow.el)
        row.classList.add('mg-commenting')
        inputRow.onCleanup = () => row.classList.remove('mg-commenting')
      } else {
        top.before(inputRow.el)
        if (target) inputRow.markChanged()
      }
      inputRow.restore(text, focused, selection)
    }
  }

  // --- Comment inputs ---

  function openFileCommentInput(tbody, beforeRow, file) {
    const inputRow = createCommentInputRow(file, null)
    tbody.insertBefore(inputRow.el, beforeRow)
    inputRow.focus()
  }

  function openCommentInput(afterRow, file, line, side) {
    const existingInput = afterRow.nextElementSibling
    if (existingInput?.classList.contains('comment-input-row')) return
    const lines = diffIndex.get(file)?.[side]
    const anchor = lines && createAnchor(lines.texts, line)
    if (!anchor) return

    const inputRow = createCommentInputRow(file, { side, anchor })
    inputRow.tintFrom(afterRow)
    afterRow.after(inputRow.el)
    afterRow.classList.add('mg-commenting')
    inputRow.onCleanup = () => afterRow.classList.remove('mg-commenting')
    inputRow.focus()
  }

  // A comment row spans the diff table: a gutter cell that keeps its line's
  // tint, as GitHub does, and a cell holding the card.
  function commentRow(className) {
    const tr = document.createElement('tr')
    tr.className = 'mg-comment-row ' + className
    const gutter = document.createElement('td')
    gutter.className = 'mg-row-gutter'
    const cell = document.createElement('td')
    tr.append(gutter, cell)
    return { tr, gutter, cell }
  }

  function tintGutter(gutter, row) {
    const kind = row?.querySelector('td.d2h-code-linenumber.d2h-del') ? 'del'
      : row?.querySelector('td.d2h-code-linenumber.d2h-ins') ? 'ins' : null
    gutter.className = 'mg-row-gutter' + (kind ? ' mg-row-gutter-' + kind : '')
  }

  function lineLabel(target) {
    return (target.side === 'left' ? 'L' : 'R') + target.anchor.line
  }

  function createCommentInputRow(file, target) {
    const isFileLevel = !target
    const { tr, gutter, cell } = commentRow('comment-input-row')
    cell.innerHTML = `
      <div class="mg-thread mg-comment-form">
        <div class="mg-thread-header">
          <span class="mg-thread-title">${isFileLevel ? 'Comment on file' : `Add a comment on line <strong>${lineLabel(target)}</strong>`}</span>
        </div>
        <div class="mg-thread-body mg-form-body">
          <div class="mg-tabs">
            <button type="button" class="mg-tab selected" data-tab="write">Write</button>
            <button type="button" class="mg-tab" data-tab="preview">Preview</button>
          </div>
          <textarea class="mg-textarea" rows="4" placeholder="${isFileLevel ? 'Comment on this file' : 'Leave a comment'}"></textarea>
          <div class="mg-md mg-preview hidden"></div>
          <div class="comment-input-actions">
            <button type="button" class="mg-btn" data-action="cancel">Cancel</button>
            <button type="button" class="mg-btn mg-btn-primary" data-action="submit">Comment</button>
          </div>
        </div>
      </div>
    `

    const textarea = cell.querySelector('textarea')
    const preview = cell.querySelector('.mg-preview')
    commentInputs.set(tr, { file, target, textarea })
    let onCleanup = null
    // Set when the commented line changed or left the diff; its line number
    // no longer names that code, so the comment goes to the file instead.
    let changed = false

    function cleanup() {
      tr.remove()
      if (onCleanup) onCleanup()
    }

    function submit() {
      const text = textarea.value.trim()
      if (!text) return
      if (isFileLevel) {
        send({ type: 'comment', file, line: 0, side: 'right', text })
      } else if (changed) {
        const quoted = `On former line ${target.anchor.line}:\n\n\`\`\`\n${target.anchor.text}\n\`\`\`\n\n${text}`
        send({ type: 'comment', file, line: 0, side: 'right', text: quoted })
      } else {
        send({ type: 'comment', file, line: target.anchor.line, side: target.side, text, anchor: target.anchor })
      }
      cleanup()
    }

    function showTab(tab) {
      for (const t of cell.querySelectorAll('.mg-tab')) t.classList.toggle('selected', t.dataset.tab === tab)
      textarea.classList.toggle('hidden', tab === 'preview')
      preview.classList.toggle('hidden', tab !== 'preview')
      if (tab === 'preview') preview.innerHTML = renderMarkdown(textarea.value.trim() || '_Nothing to preview_')
      else textarea.focus()
    }

    for (const t of cell.querySelectorAll('.mg-tab')) t.addEventListener('click', () => showTab(t.dataset.tab))

    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit() }
      if (e.key === 'Escape') cleanup()
    })

    cell.querySelector('[data-action="submit"]').addEventListener('click', submit)
    cell.querySelector('[data-action="cancel"]').addEventListener('click', cleanup)

    return {
      el: tr,
      focus: () => textarea.focus(),
      tintFrom: (row) => tintGutter(gutter, row),
      markChanged() {
        changed = true
        const note = document.createElement('span')
        note.className = 'mg-label mg-label-outdated'
        note.textContent = 'Outdated'
        note.title = 'The line changed or left the diff; this sends as a file comment'
        cell.querySelector('.mg-thread-header').append(note)
      },
      restore(text, focused, [start, end]) {
        textarea.value = text
        if (!focused) return
        textarea.focus()
        textarea.setSelectionRange(start, end)
      },
      set onCleanup(fn) { onCleanup = fn }
    }
  }

  // --- Gutter click handlers ---

  function attachGutterHandlers() {
    diffContainer.querySelectorAll('.d2h-code-linenumber').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation()
        const row = el.closest('tr')
        if (!row || row.classList.contains('d2h-info')) return

        const fileWrapper = el.closest('.d2h-file-wrapper')
        const file = fileWrapper?.querySelector('.d2h-file-name')?.textContent?.trim() ?? ''
        const lineInfo = parseLineInfo(el)
        if (!lineInfo) return

        openCommentInput(row, file, lineInfo.line, lineInfo.side)
      })
    })
  }

  function parseLineInfo(lineNumEl) {
    const text = lineNumEl.textContent.trim()
    const nums = text.split(/\s+/).filter(Boolean)
    if (nums.length === 0) return null

    const row = lineNumEl.closest('tr')
    if (!row) return null
    const isDelete = row.querySelector('.d2h-del') !== null
    const isInsert = row.querySelector('.d2h-ins') !== null

    let line, side
    if (isDelete) {
      line = parseInt(nums[0], 10)
      side = 'left'
    } else if (isInsert) {
      line = nums.length > 1 ? parseInt(nums[1], 10) : parseInt(nums[0], 10)
      side = 'right'
    } else {
      line = nums.length > 1 ? parseInt(nums[1], 10) : parseInt(nums[0], 10)
      side = 'right'
    }

    if (isNaN(line)) return null
    return { line, side }
  }

  // --- Comment threads ---

  // The server keeps each thread's record: its messages and whether it is
  // resolved. Collapse state, reply drafts and placement stay in this page.
  function applyThread(record) {
    const local = threads[record.id]
    const thread = local ?? {
      target: record.anchor ? { side: record.side, anchor: record.anchor } : null,
      el: null,
      collapsed: record.resolved,
      reply: null,
      chatShown: 0
    }
    if (local && local.resolved !== record.resolved) thread.collapsed = record.resolved
    else if (local && !record.resolved && record.messages.length > local.count) thread.collapsed = false
    thread.file = record.file
    thread.messages = record.messages
    thread.resolved = record.resolved
    thread.count = record.messages.length
    threads[record.id] = thread

    if (!thread.file) {
      for (const m of thread.messages.slice(thread.chatShown)) addChatMessage(m.from === 'user' ? 'you' : m.name, m.text)
      thread.chatShown = thread.messages.length
    } else if (thread.el) {
      renderThreadEl(thread)
    } else {
      injectThread(record.id)
    }
  }

  // A page load or reconnect brings the server's full set.
  function loadThreads(records) {
    const ids = new Set(records.map(r => r.id))
    for (const [id, thread] of Object.entries(threads)) {
      if (ids.has(id)) continue
      thread.el?.remove()
      delete threads[id]
    }
    chatHistory.replaceChildren()
    for (const thread of Object.values(threads)) thread.chatShown = 0
    for (const record of records) applyThread(record)
  }

  // An ephemeral reply shows until the agent's final reply replaces it.
  function showReply(threadId, text, ephemeral) {
    const thread = threads[threadId]
    if (!thread?.file) {
      addChatMessage(agentName, text, ephemeral)
      return
    }
    thread.messages = [...thread.messages.filter(m => !m.ephemeral), { from: 'assistant', name: agentName, text, ephemeral, at: Date.now() }]
    thread.collapsed = false
    renderThreadEl(thread)
  }

  function injectThread(threadId) {
    const thread = threads[threadId]
    if (!thread || !thread.file) return

    // A line comment follows its line; a file comment, or one whose line
    // changed, sits at the top of the file's diff.
    let anchor = thread.target && placeTarget(thread.file, thread.target)
    thread.outdated = Boolean(thread.target) && !anchor
    const insertBefore = !anchor
    if (!anchor) anchor = fileTopRow(thread.file)
    if (!anchor) return

    if (!thread.el) {
      const { tr } = commentRow('comment-thread-row')
      tr.dataset.threadId = threadId
      thread.el = tr
    }
    tintGutter(thread.el.firstChild, insertBefore ? null : anchor)

    renderThreadEl(thread)

    const existing = diffContainer.querySelector(`[data-thread-id="${threadId}"]`)
    if (existing) existing.remove()
    if (insertBefore) anchor.before(thread.el)
    else anchor.after(thread.el)
  }

  function renderMarkdown(text) {
    // eslint-disable-next-line no-undef
    try { return marked.parse(text, { breaks: true }) } catch { return escapeHtml(text) }
  }

  function renderMarkdownInline(text) {
    // eslint-disable-next-line no-undef
    try { return marked.parseInline(text) } catch { return escapeHtml(text) }
  }

  function relativeTime(at) {
    const s = Math.round((Date.now() - at) / 1000)
    if (s < 60) return 'just now'
    if (s < 3600) return `${Math.floor(s / 60)}m ago`
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`
    return new Date(at).toLocaleDateString()
  }

  setInterval(() => {
    for (const el of document.querySelectorAll('.mg-time[data-at]')) el.textContent = relativeTime(Number(el.dataset.at))
  }, 30000)

  function renderMessage(m) {
    const name = m.from === 'user' ? 'you' : m.name
    const time = m.at ? `<span class="mg-time" data-at="${m.at}" title="${new Date(m.at).toLocaleString()}">${relativeTime(m.at)}</span>` : ''
    return `<div class="mg-comment${m.ephemeral ? ' mg-comment-ephemeral' : ''}">` +
      `<div class="mg-comment-header"><span class="mg-avatar mg-avatar-${m.from}">${escapeHtml(name[0].toUpperCase())}</span>` +
      `<strong>${escapeHtml(name)}</strong>${time}</div>` +
      `<div class="mg-md mg-comment-body">${renderMarkdown(m.text)}</div></div>`
  }

  // A thread as a GitHub-style card. thread.reply holds an open reply's draft
  // so it survives re-rendering.
  function threadCard(thread, threadId) {
    const card = document.createElement('div')
    card.className = 'mg-thread' + (thread.collapsed ? ' mg-thread-collapsed' : '')
    const title = thread.target ? `Comment on line <strong>${lineLabel(thread.target)}</strong>` : 'Comment on file'
    const code = thread.outdated
      ? `<pre class="mg-thread-code"><span>${thread.target.anchor.line}</span>${escapeHtml(thread.target.anchor.text)}</pre>`
      : ''
    card.innerHTML =
      '<div class="mg-thread-header">' +
        `<button type="button" class="mg-icon-btn mg-chevron" aria-expanded="${!thread.collapsed}" title="${thread.collapsed ? 'Expand' : 'Collapse'}">${ICON_CHEVRON}</button>` +
        `<span class="mg-thread-title">${title}</span>` +
        (thread.outdated ? '<span class="mg-label mg-label-outdated" title="The line changed or left the diff">Outdated</span>' : '') +
        (thread.resolved ? '<span class="mg-label">Resolved</span>' : '') +
      '</div>' +
      '<div class="mg-thread-body">' + code + thread.messages.map(renderMessage).join('') +
        '<div class="mg-thread-reply"></div>' +
      '</div>' +
      `<div class="mg-thread-footer"><button type="button" class="mg-btn" data-action="resolve">${thread.resolved ? 'Unresolve conversation' : 'Resolve conversation'}</button></div>`

    const rerender = () => renderThreadEl(thread)
    card.querySelector('.mg-chevron').addEventListener('click', () => {
      thread.collapsed = !thread.collapsed
      rerender()
    })
    card.querySelector('[data-action="resolve"]').addEventListener('click', () => {
      send({ type: 'resolve', thread_id: threadId, resolved: !thread.resolved })
    })

    const replyEl = card.querySelector('.mg-thread-reply')
    if (thread.reply == null) {
      const trigger = document.createElement('button')
      trigger.type = 'button'
      trigger.className = 'mg-reply-trigger'
      trigger.textContent = 'Write a reply'
      trigger.addEventListener('click', () => {
        thread.reply = { text: '', focused: true }
        rerender()
      })
      replyEl.append(trigger)
      return card
    }

    replyEl.innerHTML = '<textarea rows="3" class="mg-textarea thread-reply-input" placeholder="Write a reply"></textarea>' +
      '<div class="comment-input-actions">' +
        '<button type="button" class="mg-btn" data-action="cancel">Cancel</button>' +
        '<button type="button" class="mg-btn mg-btn-primary" data-action="reply">Reply</button>' +
      '</div>'
    const input = replyEl.querySelector('textarea')
    input.value = thread.reply.text
    input.addEventListener('input', () => { thread.reply.text = input.value })
    const close = () => {
      thread.reply = null
      rerender()
    }
    const sendReply = () => {
      const text = input.value.trim()
      if (!text) return
      send({ type: 'thread_reply', thread_id: threadId, text })
      close()
    }
    replyEl.querySelector('[data-action="reply"]').addEventListener('click', sendReply)
    replyEl.querySelector('[data-action="cancel"]').addEventListener('click', close)
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); sendReply() }
      if (e.key === 'Escape' && !input.value.trim()) close()
    })
    return card
  }

  function renderThreadEl(thread) {
    if (!thread.el) return
    const cell = thread.el.lastChild
    const prev = cell.querySelector('.thread-reply-input')
    if (prev && thread.reply) thread.reply.focused = document.activeElement === prev
    const card = threadCard(thread, thread.el.dataset.threadId)
    cell.replaceChildren(card)
    const input = card.querySelector('.thread-reply-input')
    if (input && thread.reply?.focused) input.focus()
  }

  function reinjectThreads() {
    for (const threadId of Object.keys(threads)) {
      if (threads[threadId].file) injectThread(threadId)
    }
  }

  function fileTopRow(file) {
    return diffIndex.get(file)?.wrapper.querySelector('.d2h-diff-tbody tr') ?? null
  }

  // Find a line target in the current diff and refresh its anchor there.
  // Returns the row, or null when the line changed or left the diff.
  function placeTarget(file, target) {
    const lines = diffIndex.get(file)?.[target.side]
    if (!lines) return null
    const found = locateAnchor(target.anchor, lines.texts)
    if (!found) return null
    target.anchor = createAnchor(lines.texts, found.line)
    return lines.rows.get(found.line)
  }

  // --- Permission relay ---

  function showPermission(msg) {
    pendingPermission = msg.request_id
    permissionText.textContent = `Claude wants to run ${msg.tool_name}: ${msg.description}`
    permissionBar.classList.remove('hidden')
  }

  function dismissPermission() {
    if (!pendingPermission) return
    pendingPermission = null
    permissionBar.classList.add('hidden')
  }

  permissionApprove.addEventListener('click', () => {
    if (!pendingPermission) return
    send({ type: 'permission_verdict', request_id: pendingPermission, behavior: 'allow' })
    permissionBar.classList.add('hidden')
    pendingPermission = null
  })

  permissionDeny.addEventListener('click', () => {
    if (!pendingPermission) return
    send({ type: 'permission_verdict', request_id: pendingPermission, behavior: 'deny' })
    permissionBar.classList.add('hidden')
    pendingPermission = null
  })

  // --- Chat footer ---

  chatToggle.addEventListener('click', (e) => {
    if (e.target === generalInput || e.target === generalSend) return
    chatExpanded = !chatExpanded
    chatHistory.classList.toggle('hidden', !chatExpanded)
    chatIndicator.textContent = chatExpanded ? '-' : '+'
  })

  function sendGeneral() {
    const text = generalInput.value.trim()
    if (!text) return
    send({ type: 'general', text })
    generalInput.value = ''
  }

  generalSend.addEventListener('click', sendGeneral)
  generalInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      sendGeneral()
    }
  })

  const MAX_CHAT_MESSAGES = 50

  function addChatMessage(from, text, ephemeral) {
    if (!ephemeral) {
      chatHistory.querySelectorAll('.chat-ephemeral').forEach(el => el.remove())
    }
    const div = document.createElement('div')
    div.className = 'chat-message chat-' + (from === 'you' ? 'you' : 'assistant') + (ephemeral ? ' chat-ephemeral' : '')
    const content = renderMarkdown(text)
    div.innerHTML = `<strong>${escapeHtml(from)}</strong><div class="mg-md">${content}</div>`
    chatHistory.appendChild(div)
    while (chatHistory.children.length > MAX_CHAT_MESSAGES) {
      chatHistory.removeChild(chatHistory.firstChild)
    }
    chatHistory.scrollTop = chatHistory.scrollHeight
    if (!chatExpanded) {
      chatExpanded = true
      chatHistory.classList.remove('hidden')
      chatIndicator.textContent = '-'
    }
  }

  // --- Util ---

  function escapeHtml(str) {
    const div = document.createElement('div')
    div.textContent = str
    return div.innerHTML
  }

  function copyToClipboard(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text)
    }
    // Fallback for non-secure contexts (e.g. HTTP over IP)
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    document.execCommand('copy')
    document.body.removeChild(textarea)
    return Promise.resolve()
  }
})()
