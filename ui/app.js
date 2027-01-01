// The review page: makes each of its parts, joins them up, and passes on what
// the server sends.

import { createBasePicker } from './base-picker.js'
import { createCommentBoxes } from './comment-box.js'
import { createCommentsPanel } from './comments-panel.js'
import { createConnection } from './connection.js'
import { createDiffView } from './diff-view.js'
import { escapeHtml } from './dom.js'
import { drawCode } from './draw-diff.js'
import { createDrawings } from './drawings.js'
import { createEarlier } from './earlier.js'
import { createFileTree } from './file-tree.js'
import { createGeneralComment } from './general-comment.js'
import { ICON_COMMENT, ICON_DRAWING, ICON_FILE_DIFF, ICON_SEARCH, ICON_X } from './icons.js'
import { createOutbox } from './outbox.js'
import { createPanels, createTabPanel } from './panels.js'
import { createPermissionBar } from './permission-bar.js'
import { createTabComments } from './tab-comments.js'
import { createTheme } from './theme.js'
import { createThreads } from './threads.js'

const byId = (id) => document.getElementById(id)
const diffContainer = byId('diff-container')
const commentsPanel = byId('comments-panel')
const tabCommentButton = byId('tab-comment')
const tabCommentLists = byId('tab-comments')
const baseButton = byId('base')
const statusEl = byId('status')

// --- Parts ---

createTheme(byId('theme-toggle'), { light: byId('hljs-light'), dark: byId('hljs-dark') })

const connection = createConnection({
  onMessage: handleMessage,
  onOpen: () => drawings.tellComments(),
  onLost() {
    drawings.tellComments()
    basePicker.fail('Disconnected: choose again once the page has reconnected.')
    outbox.lose()
  },
  setStatus
})
const { send, fetchApi } = connection

const outbox = createOutbox({
  connection,
  copyButton: byId('unsent'),
  onSent: (id) => boxes.forgetSent(id)
})

const drawings = createDrawings({
  tabs: byId('view-tabs'),
  diff: diffContainer,
  frames: byId('drawings'),
  closedButton: byId('closed-drawings'),
  closedList: byId('closed-list'),
  icons: { diff: ICON_FILE_DIFF, drawing: ICON_DRAWING, close: ICON_X },
  send,
  openFile: (file, line) => { void diff.showLine(file, line) },
  changesIn: (source) => tabComments.changesIn(source),
  drawCode,
  comment: (drawing, source, lines, block) => tabComments.openOnCode(drawing, source, lines, block),
  commentsOn: (drawing, source) => [...threads.onCode(source), ...tabComments.draftsOn(drawing, source)],
  toggleThread: (id) => threads.toggle(id),
  isWriting: () => document.activeElement.matches('#stage textarea') || drawings.isWriting(),
  onShow(id) {
    tabComments.show(id)
    threads.redrawReplies()
  }
})

const diff = createDiffView({
  container: diffContainer,
  loadingState: byId('loading-state'),
  emptyState: byId('empty-state'),
  fetchApi,
  comments: {
    all: () => [...threads.all(), ...boxes.inDiff()],
    lift: () => boxes.lift(),
    place(drafts) {
      threads.placeAll()
      boxes.place(drafts)
    },
    openOnLines: (path, rows) => boxes.openOnLines(path, rows),
    openOnFile: (path, firstRow) => boxes.openOnFile(path, firstRow)
  },
  onDraw(paths) {
    tabComments.placeDrafts()
    drawings.setFiles(paths)
  },
  onFile: (path) => tree.setActive(path),
  uncover: () => drawings.show(null)
})

const boxes = createCommentBoxes({ container: diffContainer, diff, outbox })

tabCommentButton.insertAdjacentHTML('afterbegin', ICON_COMMENT)
createTabPanel(tabCommentLists)
const tabComments = createTabComments({
  button: tabCommentButton,
  lists: tabCommentLists,
  cards: byId('tab-cards'),
  diff,
  drawings,
  boxes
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
  diff,
  drawings,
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
  stage: diffContainer,
  threads,
  boxes,
  earlier
})

const tree = createFileTree({
  panel: byId('file-tree'),
  toggle: byId('tree-toggle'),
  files: diff.files,
  countThreads: threads.countByFile,
  goTo: diff.goToFile,
  layOut: createPanels({ tree: byId('file-tree'), comments: commentsPanel, onDrag: diff.skipHiddenFiles })
})

const basePicker = createBasePicker({
  popover: byId('base-picker'),
  button: baseButton,
  search: async (query) => {
    const res = await fetchApi('/api/bases?q=' + encodeURIComponent(query))
    if (!res.ok) throw new Error(res.statusText)
    return res.json()
  },
  choose: (base) => {
    if (connection.isReady()) send({ type: 'set_base', base })
    else basePicker.fail('Disconnected: choose again once the page has reconnected.')
  }
})
document.querySelector('#base-picker .mg-filter-icon').innerHTML = ICON_SEARCH
document.querySelector('#base-picker .mg-icon-btn').innerHTML = ICON_X

const permission = createPermissionBar(byId('permission-bar'), (requestId, behavior) => {
  send({ type: 'permission_verdict', request_id: requestId, behavior })
})

const generalComment = createGeneralComment(byId('chat-toggle'), outbox)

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
  const unsaved = !outbox.isEmpty() || generalComment.hasText() || boxes.hasHeldText() ||
    drafts.some((t) => t.value.trim()) || threads.all().some((thread) => thread.reply?.text.trim())
  if (unsaved) e.preventDefault()
})

// --- Header ---

function setStatus(text, alert = false) {
  statusEl.textContent = text
  statusEl.title = text
  statusEl.classList.toggle('mg-status-alert', alert)
}

// A slow repository is polled less often, and a failing diff leaves the view stale: say so.
function showPoll(poll) {
  if (!poll) return
  if (poll.error) setStatus('diff failed: ' + poll.error, true)
  else setStatus(poll.everyMs >= 1000 ? `watching, every ${Math.round(poll.everyMs / 1000)}s` : 'watching')
}

// `from` is the commit the diff starts at.
function showBase(base, from) {
  baseButton.querySelector('.mg-base-name').textContent = base ?? 'HEAD'
  // A base given as a hash already says where the diff starts, if it starts there.
  baseButton.querySelector('.mg-base-from').textContent = base && !from.startsWith(base) ? from.slice(0, 7) : ''
  baseButton.title = base ? `The diff starts at ${from}, the merge-base of ${base} and HEAD` : `The diff starts at HEAD, ${from}`
  basePicker.show(base)
}

// The agent's title and the client's session ID tell one session's review
// from another's; the tab falls back to the project's directory name.
let projectDir = ''
function showSession(title, session) {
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
  const name = title || projectDir.split(/[\\/]/).filter(Boolean).pop()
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
  switch (msg.type) {
    case 'init': {
      const restarted = instance !== null && msg.instance !== instance
      diff.retry()
      instance = msg.instance
      if (restarted) {
        threads.forget()
        panel.addBoxes(tabComments.release())
        drawings.clear()
      }
      byId('project-dir').innerHTML = `<bdi>${escapeHtml(msg.projectDir)}</bdi>`
      projectDir = msg.projectDir
      showSession(msg.title, msg.session)
      showBase(msg.base ?? null, msg.from)
      threads.setNames(typeof msg.agentName === 'string' && msg.agentName ? msg.agentName : 'agent', msg.reviewer || 'you')
      showPickup(msg.pickup)
      // First, so that the diff opens the lines they're on.
      threads.load(msg.threads ?? [], msg.earlier ?? [])
      void diff.show(msg.diff)
      drawings.load(msg.drawings ?? [])
      showPoll(msg.poll)
      connection.setReady()
      outbox.resend(restarted)
      break
    }
    case 'ack':
      outbox.acknowledge(msg.client_id, msg.error)
      break
    case 'poll':
      showPoll(msg)
      break
    case 'pickup':
      showPickup(msg)
      break
    case 'diff': {
      const isNew = !diff.isLatest(msg.diff)
      showBase(msg.base ?? null, msg.from)
      drawings.setCode(msg.code ?? {}, isNew)
      if (isNew) {
        void diff.show(msg.diff)
        permission.dismiss()
      } else {
        tabComments.placeDrafts()
      }
      break
    }
    case 'threads': {
      const view = diff.captureView()
      threads.load(msg.threads, msg.earlier)
      diff.restoreView(view)
      break
    }
    case 'stopped':
      connection.setStopped(typeof msg.why === 'string' ? msg.why : null)
      break
    case 'title':
      showSession(msg.title)
      break
    case 'base_error':
      basePicker.fail(msg.error, msg.base)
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
      tabComments.placeDrafts()
      break
    case 'drawing_closed':
      drawings.setClosed(msg.id, msg.closed)
      break
  }
}

connection.connect()
