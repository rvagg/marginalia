// The review page: makes each of its parts, joins them up, and passes on what
// the server sends.

import { createBasePicker } from './base-picker.js'
import { createCommentsPanel } from './comments-panel.js'
import { createConnection } from './connection.js'
import { drawCode } from './draw-diff.js'
import { createDrawings } from './drawings.js'
import { createEarlier } from './earlier.js'
import { createFileTree } from './file-tree.js'
import { createGeneralComment } from './general-comment.js'
import { ICON_COMMENT, ICON_SEARCH, ICON_X } from './icons.js'
import { createOutbox } from './outbox.js'
import { createPanels, createTabPanel } from './panels.js'
import { createPermissionBar } from './permission-bar.js'
import { createTabComments } from './tab-comments.js'
import { createTheme } from './theme.js'
import { createThreads } from './threads.js'
import { createViews } from './views.js'
import { createWhere } from './where.js'
import { createWorktreePicker } from './worktree-picker.js'
import { createWorktrees } from './worktrees.js'

const byId = (id) => document.getElementById(id)
const commentsPanel = byId('comments-panel')
const tabCommentButton = byId('tab-comment')
const tabCommentLists = byId('tab-comments')
const statusEl = byId('status')
const loadingNote = byId('loading-state')
const DISCONNECTED = 'Disconnected: choose again once the page has reconnected.'

// --- Parts ---

createTheme(byId('theme-toggle'), { light: byId('hljs-light'), dark: byId('hljs-dark') })

const connection = createConnection({
  onMessage: handleMessage,
  onOpen() {
    setStatus('connecting...')
    showLoading('Connecting...')
    drawings.tellComments()
  },
  onLost() {
    drawings.tellComments()
    basePicker.fail(DISCONNECTED)
    worktreePicker.fail(DISCONNECTED)
    outbox.lose()
  },
  onTrouble: showTrouble
})
const { send, fetchApi } = connection

const outbox = createOutbox({
  connection,
  copyButton: byId('unsent'),
  onSent(id) { for (const { boxes } of worktrees.all()) boxes.forgetSent(id) }
})

const views = createViews({
  bar: byId('view-tabs'),
  adder: byId('add-worktree'),
  onShow(id) {
    const drawing = drawings.shown()
    worktrees.setCurrent(drawing?.dir ?? id)
    showWhere()
    tabComments.show(drawing?.id)
    threads.redrawReplies()
  }
})

const drawings = createDrawings({
  views,
  frames: byId('drawings'),
  closedButton: byId('closed-drawings'),
  closedList: byId('closed-list'),
  send,
  openFile: (dir, file, line) => { void worktrees.get(dir).diff.showLine(file, line) },
  changesIn: (source) => tabComments.changesIn(source),
  drawCode,
  comment: (drawing, source, lines, block) => tabComments.openOnCode(drawing, source, lines, block),
  commentsOn: (drawing, source) => [...threads.onCode(source), ...tabComments.draftsOn(drawing, source)],
  toggleThread: (id) => threads.toggle(id),
  wouldInterrupt,
  onScroll: () => showEdge()
})

const worktrees = createWorktrees({
  host: byId('diffs'),
  views,
  outbox,
  fetchApi,
  threadsIn: (dir) => threads.in(dir),
  placeThreads: (dir) => threads.placeIn(dir),
  onDraw(dir, paths) {
    loadingNote.classList.add('hidden')
    tabComments.placeDrafts(dir)
    drawings.setFiles(dir, paths)
  },
  onFile: (path) => tree.setActive(path),
  onCurrent(worktree) {
    showPageTitle()
    // Until then the status is about the connection.
    if (connection.isReady()) showPoll(worktree.poll)
    basePicker.restart(worktree.base)
    tree.show(worktree.dir)
    tree.setActive(worktree.diff.fileInView())
  }
})
const currentDir = () => worktrees.current()?.dir

tabCommentButton.insertAdjacentHTML('afterbegin', ICON_COMMENT)
createTabPanel(tabCommentLists)
const tabComments = createTabComments({
  button: tabCommentButton,
  lists: tabCommentLists,
  cards: byId('tab-cards'),
  worktrees,
  drawings
})

const earlier = createEarlier({
  fold: byId('earlier'),
  fetchApi,
  isOnShow: (id) => threads.has(id),
  card: (record) => threads.earlierCard(record)
})

const threads = createThreads({
  outbox,
  send,
  views,
  worktrees,
  tabComments,
  earlier,
  onChange() {
    tree.render()
    drawings.tellComments()
    panel.render()
  },
  showInPanel: (id) => panel.show(id),
  onGoTo: () => panel.uncoverStage()
})

const panel = createCommentsPanel({
  panel: commentsPanel,
  toggle: byId('comments-toggle'),
  minimizeToggle: byId('minimize-toggle'),
  stage: byId('stage'),
  threads,
  earlier
})

const tree = createFileTree({
  panel: byId('file-tree'),
  toggle: byId('tree-toggle'),
  files: () => worktrees.current()?.diff.files() ?? [],
  countThreads: () => threads.countByFile(currentDir()),
  goTo: (path) => worktrees.current().diff.goToFile(path),
  layOut: createPanels({
    tree: byId('file-tree'),
    comments: commentsPanel,
    onDrag(dragging) { for (const { diff } of worktrees.all()) diff.skipHiddenFiles(dragging) }
  })
})

const basePicker = createBasePicker({
  popover: byId('base-picker'),
  button: byId('base'),
  search: async (query) => {
    const res = await fetchApi(`/api/bases?${new URLSearchParams({ dir: currentDir(), q: query })}`)
    if (!res.ok) throw new Error(res.statusText)
    return res.json()
  },
  choose: (base) => {
    if (connection.isReady()) send({ type: 'set_base', dir: currentDir(), base })
    else basePicker.fail(DISCONNECTED)
  }
})
document.querySelector('#base-picker .mg-filter-icon').innerHTML = ICON_SEARCH
document.querySelector('#base-picker .mg-icon-btn').innerHTML = ICON_X

const worktreePicker = createWorktreePicker({
  popover: byId('worktree-picker'),
  button: byId('add-worktree'),
  countChanges: async () => {
    const res = await fetchApi('/api/worktrees')
    if (!res.ok) throw new Error(res.statusText)
    return (await res.json()).changes
  },
  add: (dir) => {
    if (connection.isReady()) send({ type: 'open_folder', dir })
    else worktreePicker.fail(DISCONNECTED)
  }
})
// Those of the folders' repositories, open or not.
let known = []
function offerWorktrees(latest = known) {
  known = latest
  const others = known.filter(({ dir }) => !worktrees.get(dir))
  worktreePicker.offer(others)
  views.setAdder(others.length > 0)
}

const permission = createPermissionBar(byId('permission-bar'), (requestId, behavior) => {
  send({ type: 'permission_verdict', request_id: requestId, behavior })
})

const generalComment = createGeneralComment(byId('chat-toggle'), outbox, currentDir)

function wouldInterrupt({ dir }) {
  return document.activeElement.matches('#stage textarea') || drawings.isWriting() ||
    // A general comment goes to the folder on show when it's sent.
    (dir !== currentDir() && generalComment.hasText())
}

// A thread says which drawing answered it.
document.addEventListener('click', (e) => {
  const link = e.target.closest('[data-drawing]')
  if (!link) return
  drawings.open(link.dataset.drawing)
  panel.uncoverStage()
})

// Leaving would lose what the server doesn't have yet, Copy unsent included.
window.addEventListener('beforeunload', (e) => {
  const drafts = [...document.querySelectorAll('.comment-input-row textarea, .thread-reply-input')]
  const unsaved = !outbox.isEmpty() || generalComment.hasText() || worktrees.all().some(({ boxes }) => boxes.hasHeldText()) ||
    drafts.some((t) => t.value.trim()) || threads.all().some((thread) => thread.reply?.text.trim())
  if (unsaved) e.preventDefault()
})

// --- Header ---

function setStatus(text, alert = false) {
  statusEl.textContent = text
  statusEl.title = text
  statusEl.classList.toggle('mg-status-alert', alert)
}

// What's in the middle of the page until there's a diff to put there.
function showLoading(text, stuck = false) {
  loadingNote.querySelector('p').textContent = text
  loadingNote.classList.toggle('mg-stuck', stuck)
}

function showTrouble(status, advice) {
  setStatus(status, true)
  showLoading(advice, true)
}

// A slow repository is polled less often, and a failing diff leaves the view stale: say so.
function showPoll(poll) {
  if (poll.error) setStatus('diff failed: ' + poll.error, true)
  else setStatus(poll.everyMs >= 1000 ? `watching, every ${Math.round(poll.everyMs / 1000)}s` : 'watching')
}

const where = createWhere(byId('where'))
function showWhere() {
  where.show(worktrees.current(), drawings.shown())
  showEdge()
}

function showEdge() {
  const drawing = drawings.shown()
  where.setScrolled((drawing ? drawing.scroll ?? 0 : worktrees.current().container.scrollTop) > 0)
}
// Scrolling doesn't bubble.
byId('diffs').addEventListener('scroll', showEdge, { capture: true, passive: true })

// The agent's title and the client's session ID tell one session's review
// from another's; the browser's tab falls back to the folder's name.
let title = null
function showSession(newTitle, session) {
  title = newTitle
  const titleEl = byId('session-title')
  const idEl = byId('session-id')
  titleEl.textContent = title || ''
  titleEl.title = title || ''
  titleEl.classList.toggle('hidden', !title)
  if (session !== undefined) {
    idEl.textContent = session ? session.slice(0, 8) : ''
    idEl.title = session ? 'Session ' + session : ''
    idEl.classList.toggle('hidden', !session)
  }
  byId('session-sep').classList.toggle('hidden', titleEl.classList.contains('hidden') && idEl.classList.contains('hidden'))
  showPageTitle()
}

function showPageTitle() {
  const name = title || currentDir()?.split(/[\\/]/).filter(Boolean).pop()
  document.title = name ? name + ' \u00b7 marginalia' : 'marginalia'
}

// Whether comments reach the agent, as the server sees it.
function showPickup({ ask = false, unseen = [] } = {}) {
  byId('ask-notice').classList.toggle('hidden', !ask)
  threads.setUnseen(unseen)
}

// --- Messages ---

// The review this page is showing; another one means its threads are gone.
let instance = null

function handleMessage(msg) {
  if (msg.type === 'init') {
    try {
      openReview(msg)
    } catch (err) {
      // Most likely an update changed the page's files while its server was running.
      console.error(err)
      showTrouble(`can't open the review: ${err.message}`, "This page can't show the review. If marginalia was updated while the agent was running, restart the agent's session and ask it for the URL.")
    }
  } else if (connection.isReady() || msg.type === 'stopped') {
    applyMessage(msg)
  }
}

function openReview(msg) {
  const restarted = instance !== null && msg.instance !== instance
  const opening = msg.instance !== instance
  const before = new Set(worktrees.all().map(({ dir }) => dir))
  instance = msg.instance
  if (restarted) {
    threads.forget()
    panel.addBoxes(tabComments.release())
    drawings.clear()
  }
  panel.addBoxes(worktrees.set(msg.folders))
  showSession(msg.title, msg.session)
  showWhere()
  basePicker.show(worktrees.current().base)
  threads.setNames(typeof msg.agentName === 'string' && msg.agentName ? msg.agentName : 'agent', msg.reviewer || 'you')
  showPickup(msg.pickup)
  // First, so that the diffs open the lines they're on.
  threads.load(msg.threads ?? [], msg.earlier ?? [], { mark: !opening })
  for (const folder of msg.folders) {
    const { diff } = worktrees.get(folder.dir)
    // What happened to a covered one while the page was away.
    if (!opening && !(before.has(folder.dir) && diff.isLatest(folder.diff))) views.mark(folder.dir)
    diff.retry()
    void diff.show(folder.diff)
  }
  showPoll(worktrees.current().poll)
  drawings.load(msg.drawings ?? [])
  offerWorktrees(msg.worktrees)
  connection.setReady()
  outbox.resend(restarted)
}

function applyMessage(msg) {
  switch (msg.type) {
    case 'ack':
      outbox.acknowledge(msg.client_id, msg.error)
      break
    case 'folder':
      worktrees.add(msg)
      void worktrees.get(msg.dir).diff.show(msg.diff)
      if (worktreePicker.take(msg.dir)) {
        views.show(msg.dir)
        views.focus()
      } else {
        views.mark(msg.dir)
      }
      offerWorktrees()
      break
    case 'folder_error':
      worktreePicker.fail(msg.error, msg.dir)
      break
    case 'worktrees':
      offerWorktrees(msg.worktrees)
      break
    case 'poll':
      worktrees.get(msg.dir).poll = msg
      if (msg.dir === currentDir()) showPoll(msg)
      break
    case 'pickup':
      showPickup(msg)
      break
    case 'diff': {
      const worktree = worktrees.get(msg.dir)
      const isNew = !worktree.diff.isLatest(msg.diff)
      worktree.base = msg.base ?? null
      worktree.from = msg.from
      worktree.branch = msg.branch
      if (worktree === worktrees.current()) {
        showWhere()
        basePicker.show(worktree.base)
      }
      drawings.setCode(msg.dir, msg.code ?? {}, isNew)
      if (isNew) {
        void worktree.diff.show(msg.diff)
        views.mark(msg.dir)
        permission.dismiss()
      } else {
        tabComments.placeDrafts(msg.dir)
      }
      break
    }
    case 'threads':
      worktrees.holdPlaces(() => threads.load(msg.threads, msg.earlier))
      break
    case 'stopped':
      connection.setStopped(typeof msg.why === 'string' ? msg.why : null)
      break
    case 'title':
      showSession(msg.title)
      break
    case 'base_error':
      if (msg.dir === currentDir()) basePicker.fail(msg.error, msg.base)
      break
    case 'permission_dismiss':
      permission.dismiss()
      break
    case 'reply':
      threads.showReply(msg.thread_id, msg.text, msg.ephemeral)
      permission.dismiss()
      break
    case 'thread':
      threads.apply(msg.thread)
      // The agent moving on means its prompt was answered elsewhere; the
      // reviewer's own comments say nothing about it.
      if (msg.thread.messages.at(-1)?.from === 'assistant') permission.dismiss()
      break
    case 'status':
      setStatus(msg.text)
      permission.dismiss()
      break
    case 'permission':
      permission.show(msg)
      break
    case 'drawing':
      drawings.draw(msg.drawing, msg.open)
      tabComments.placeDrafts(msg.drawing.dir)
      break
    case 'drawing_closed':
      drawings.setClosed(msg.id, msg.closed)
      break
  }
}

connection.connect()
