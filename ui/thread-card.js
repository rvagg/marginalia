// A conversation as a GitHub-style card: inline, which is in the diff or a
// drawing's tab, in the Comments panel, or among the earlier ones.

import { escapeHtml } from './dom.js'
import { ICON_CHEVRON, ICON_CLOCK, ICON_DRAWING, ICON_FOLD } from './icons.js'
import { renderMarkdown } from './markdown.js'
import { showSendState } from './outbox.js'
import { codeQuote, isFixed, lineLabel, lineName, plainLineLabel } from './targets.js'

/** @typedef {'inline' | 'panel' | 'earlier'} View */

/**
 * @param {object} options
 * @param {ReturnType<typeof import('./outbox.js').createOutbox>} options.outbox
 * @param {{ agent: string, reviewer: string }} options.names
 * @param {() => boolean} options.isMinimized
 * @param {(thread: object) => boolean} options.isUnseen whether it has a comment the agent shows no sign of having
 * @param {(thread: object) => boolean} options.isPutAway
 * @param {(thread: object) => string | null} options.folderOf names its folder, when the review has several
 * @param {object} options.actions what the reviewer can do to a thread
 * @param {(thread: object) => void} options.actions.redraw shows a change to it in every view
 * @param {(thread: object) => void} options.actions.resolve resolves it, or unresolves it
 * @param {(thread: object) => void} options.actions.goTo
 * @param {(thread: object) => void} options.actions.toggle opens it from its bubble, or closes it to one
 * @param {(thread: object) => void} options.actions.replyToEarlier
 * @param {(thread: object) => void} options.actions.cancelReply
 */
export function createThreadCards({ outbox, names, isMinimized, isUnseen, isPutAway, folderOf, actions }) {
  function authorName(m) {
    return m.from === 'user' ? names.reviewer : (m.name ?? names.agent)
  }

  function avatar(m) {
    return `<span class="mg-avatar mg-avatar-${m.from}">${escapeHtml([...authorName(m)][0].toUpperCase())}</span>`
  }

  function renderMessage(m) {
    const time = m.at ? `<span class="mg-time" data-at="${m.at}" title="${new Date(m.at).toLocaleString()}">${relativeTime(m.at)}</span>` : ''
    return `<div class="mg-comment${m.ephemeral ? ' mg-comment-ephemeral' : ''}">` +
      `<div class="mg-comment-header">${avatar(m)}<strong>${escapeHtml(authorName(m))}</strong>${time}</div>` +
      (m.drawing
        ? `<button type="button" class="mg-btn mg-drawing-link" data-drawing="${escapeHtml(m.drawing.id)}">${ICON_DRAWING}<span>${escapeHtml(m.drawing.title)}</span></button></div>`
        : `<div class="mg-md mg-comment-body">${renderMarkdown(m.text)}</div></div>`)
  }

  setInterval(() => {
    for (const el of document.querySelectorAll('.mg-time[data-at]')) el.textContent = relativeTime(Number(el.dataset.at))
  }, 30000)

  // Each view collapses on its own; thread.reply holds an open reply's draft for both.
  function threadCard(thread, view) {
    const collapsedKey = view === 'panel' ? 'panelCollapsed' : 'collapsed'
    const collapsed = thread[collapsedKey]
    const card = document.createElement('div')
    card.className = 'mg-thread' + (collapsed ? ' mg-thread-collapsed' : '')
    card.innerHTML =
      '<div class="mg-thread-header">' +
        `<button type="button" class="mg-icon-btn mg-chevron" data-action="collapse" aria-expanded="${!collapsed}" title="${collapsed ? 'Expand' : 'Collapse'}">${ICON_CHEVRON}</button>` +
        `<span class="mg-thread-title">${titleOf(thread, view)}</span>` +
        (view !== 'inline' ? folderLabel(thread) : '') +
        (thread.where === 'outdated' ? '<span class="mg-label mg-label-outdated" title="The line changed or left the diff">Outdated</span>' : '') +
        (view === 'panel' && thread.where === 'gone' && !isFixed(thread.target) ? '<span class="mg-label" title="The file is not in the diff">Not in diff</span>' : '') +
        (thread.resolved ? '<span class="mg-label">Resolved</span>' : '') +
        (view === 'inline' && isMinimized() && thread.target ? `<button type="button" class="mg-icon-btn mg-thread-minimize" data-action="minimize" title="Minimize to a bubble">${ICON_FOLD}</button>` : '') +
      '</div>' +
      '<div class="mg-thread-body">' +
        (view !== 'inline' && thread.target ? codeQuote(thread.target) : '') +
        thread.messages.map(renderMessage).join('') +
        (isUnseen(thread) && !thread.resolved
          ? `<div class="mg-thread-unseen">${ICON_CLOCK}<span>The agent hasn't picked this up yet. If it isn't busy, ask it to check marginalia.</span></div>` : '') +
        '<div class="mg-thread-reply"></div>' +
      '</div>' +
      (view === 'earlier' || isPutAway(thread) ? ''
        : `<div class="mg-thread-footer"><button type="button" class="mg-btn" data-action="resolve">${thread.resolved ? 'Unresolve conversation' : 'Resolve conversation'}</button></div>`)

    const on = (action, handle) => card.querySelector(`[data-action="${action}"]`)?.addEventListener('click', handle)
    on('collapse', () => {
      thread[collapsedKey] = !collapsed
      actions.redraw(thread)
    })
    on('resolve', () => actions.resolve(thread))
    on('jump', () => actions.goTo(thread))
    on('minimize', () => actions.toggle(thread))
    addReply(card.querySelector('.mg-thread-reply'), thread, view)
    return card
  }

  function folderLabel(thread) {
    const name = folderOf(thread)
    return name === null ? '' : `<span class="mg-label" title="${escapeHtml(thread.dir)}">${escapeHtml(name)}</span>`
  }

  function titleOf({ file, target, drawing, where }, view) {
    if (view === 'inline') {
      return target ? `Comment on ${lineLabel(target)}` : drawing ? `Comment on "${escapeHtml(drawing.title)}"` : 'Comment on file'
    }
    const name = file ?? drawing?.title
    if (!name) return 'General comment'
    const label = view === 'earlier'
      ? `<span class="mg-thread-file" title="${escapeHtml(name)}">${escapeHtml(name)}</span>`
      : `<button type="button" class="mg-thread-file" data-action="jump" title="${!file ? 'Show the tab' : where === 'gone' ? 'Show the code' : 'Show in diff'}">${escapeHtml(name)}</button>`
    return `${label}<span>${file ? lineName(target) : 'Tab'}</span>`
  }

  // One reply box per thread, in the view it was opened in; the other view
  // offers to bring it over, text and caret intact.
  function addReply(host, thread, view) {
    if (!thread.reply) {
      host.append(replyTrigger('Write a reply', () => {
        if (view === 'earlier') return actions.replyToEarlier(thread)
        thread.reply = { text: '', view }
        actions.redraw(thread)
      }))
    } else if (thread.reply.view !== view) {
      const where = thread.reply.view === 'panel' ? 'in the Comments panel' : thread.target ? 'beside the line' : `in the ${thread.drawing ? 'tab' : 'diff'}`
      const move = replyTrigger(`Replying ${where}. Continue here`, () => {
        thread.reply.view = view
        actions.redraw(thread)
      })
      move.classList.add('mg-reply-elsewhere')
      host.append(move)
    } else {
      addReplyBox(host, thread)
    }
  }

  function replyTrigger(text, onClick) {
    const trigger = document.createElement('button')
    trigger.type = 'button'
    trigger.className = 'mg-reply-trigger'
    trigger.dataset.action = 'write'
    trigger.textContent = text
    trigger.addEventListener('click', onClick)
    return trigger
  }

  function addReplyBox(host, thread) {
    host.innerHTML = '<textarea rows="3" class="mg-textarea thread-reply-input" placeholder="Write a reply"></textarea>' +
      '<div class="comment-input-actions">' +
        '<span class="mg-send-state" role="status"></span>' +
        '<button type="button" class="mg-btn" data-action="cancel">Cancel</button>' +
        '<button type="button" class="mg-btn mg-btn-primary" data-action="reply">Reply</button>' +
      '</div>'
    const input = host.querySelector('textarea')
    const replyBtn = host.querySelector('[data-action="reply"]')
    input.value = thread.reply.text
    const { locked, busy } = showSendState(host, outbox.get(thread.reply.pending))
    input.readOnly = locked
    replyBtn.disabled = busy
    // A re-render rebuilds the box; the caret goes back where it was.
    const keep = () => {
      if (!thread.reply) return
      thread.reply.text = input.value
      thread.reply.caret = [input.selectionStart, input.selectionEnd]
      outbox.revise(thread.reply.pending, input.value.trim())
      showSendState(host, outbox.get(thread.reply.pending))
    }
    for (const type of ['input', 'keyup', 'mouseup', 'select']) input.addEventListener(type, keep)
    const cancel = () => {
      outbox.discard(thread.reply?.pending)
      actions.cancelReply(thread)
    }
    const sendReply = () => {
      const text = input.value.trim()
      if (!text) return
      const compose = (t) => ({ type: 'thread_reply', thread_id: thread.id, text: t })
      thread.reply.pending = outbox.submitFrom(thread.reply.pending, text, compose, replyLabel(thread), (entry) => {
        if (entry.state === 'sent' && thread.reply?.pending === entry.id) thread.reply = null
        actions.redraw(thread)
      })
    }
    replyBtn.addEventListener('click', sendReply)
    host.querySelector('[data-action="cancel"]').addEventListener('click', cancel)
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); sendReply() }
      if (e.key === 'Escape' && !input.value.trim()) cancel()
    })
  }

  return {
    /** Replaces host's card, keeping the reply box focused if it was. */
    mount(thread, view, host) {
      const focused = document.activeElement?.classList.contains('thread-reply-input') && host.contains(document.activeElement)
      const card = threadCard(thread, view)
      host.replaceChildren(card)
      if (focused || thread.reply?.view === view) {
        const input = card.querySelector('.thread-reply-input')
        if (input && (focused || document.activeElement === document.body || !document.activeElement)) {
          input.focus()
          if (thread.reply.caret) input.setSelectionRange(...thread.reply.caret)
        }
      }
    },

    /** What a minimized thread is at the end of its line, where it opens and closes. */
    bubble(thread) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'mg-bubble' + (thread.shown ? ' pressed' : '')
      btn.title = thread.shown ? 'Hide conversation' : 'Show conversation'
      btn.innerHTML = avatar(thread.messages[0]) + `<span>${thread.messages.length}</span>`
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        actions.toggle(thread)
      })
      return btn
    }
  }
}

/** Names a reply in a copy of what wasn't sent. */
export function replyLabel({ file, target, drawing }) {
  return 'Reply on ' + (file ? file + (target ? ', ' + plainLineLabel(target) : '') : drawing ? `"${drawing.title}"` : 'a general comment')
}

function relativeTime(at) {
  const s = Math.round((Date.now() - at) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return new Date(at).toLocaleDateString()
}
