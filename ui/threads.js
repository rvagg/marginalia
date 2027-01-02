// The review's conversations. The server keeps each one's record: its messages
// and whether it is resolved. Where it goes, whether it is open and the draft of
// a reply belong to this page.

import { commentRow, tintGutter } from './draw-diff.js'
import { markCommenting } from './pick-lines.js'
import { isFixed } from './targets.js'
import { createThreadCards, replyLabel } from './thread-card.js'

/**
 * @param {object} options
 * @param {ReturnType<typeof import('./outbox.js').createOutbox>} options.outbox
 * @param {(msg: object) => void} options.send
 * @param {ReturnType<typeof import('./views.js').createViews>} options.views
 * @param {ReturnType<typeof import('./worktrees.js').createWorktrees>} options.worktrees
 * @param {ReturnType<typeof import('./tab-comments.js').createTabComments>} options.tabComments
 * @param {ReturnType<typeof import('./earlier.js').createEarlier>} options.earlier
 * @param {() => void} options.onChange called after any change to the threads, for what lists or counts them
 * @param {(id: string) => void} options.showInPanel
 * @param {() => void} options.onGoTo called once a thread was gone to, in the diff or a tab
 */
export function createThreads({ outbox, send, views, worktrees, tabComments, earlier, onChange, showInPanel, onGoTo }) {
  const threads = new Map()
  const names = { agent: 'agent', reviewer: 'you' }
  // Threads with a comment the agent has had a while and shows no sign of having.
  let unseen = new Set()
  let minimized = localStorage.getItem('marginalia-minimize') === '1'

  const cards = createThreadCards({
    outbox,
    names,
    isMinimized: () => minimized,
    isUnseen: ({ id }) => unseen.has(id),
    isPutAway,
    folderOf: ({ dir }) => worktrees.nameOf(dir),
    actions: {
      redraw,
      resolve: ({ id, resolved }) => send({ type: 'resolve', thread_id: id, resolved: !resolved }),
      goTo,
      toggle: toggleThread,
      replyToEarlier,
      cancelReply(thread) {
        thread.reply = null
        if (isPutAway(thread)) {
          dropThread(thread)
          earlier.render()
        }
        redraw(thread)
      }
    }
  })

  const all = () => [...threads.values()]
  const threadsIn = (dir) => all().filter((thread) => thread.dir === dir)
  const diffOf = ({ dir }) => worktrees.get(dir).diff

  function isPutAway({ id }) {
    return earlier.has(id)
  }

  function newThread(record) {
    return {
      id: record.id,
      dir: record.dir,
      file: record.file,
      drawing: record.drawing,
      messages: record.messages,
      resolved: record.resolved,
      target: record.anchor ? { side: record.side, anchor: record.anchor, commit: record.commit, keptAt: record.keptAt, ...(record.start && { start: record.start, code: record.code }) } : null,
      // Where it is: on its line, at the top of its file, outdated (its line
      // changed), gone (the diff doesn't have its file), drawing (it's under
      // that), general, or earlier.
      where: null,
      // Its card in the diff or under a drawing, and the one a drawing's frame copies.
      el: null,
      tabEl: null,
      bubble: null,
      // Takes away the bar beside its range, which shows while the pointer is over it.
      unmark: null,
      collapsed: record.resolved,
      panelCollapsed: record.resolved,
      // { text, view, pending, caret } while a reply is being written.
      reply: null,
      // Whether it is open while the others are minimized.
      shown: false,
      // How many messages the record had when last seen.
      count: 0
    }
  }

  // --- Changes from the server ---

  function applyThread(record, { quiet = false } = {}) {
    const local = threads.get(record.id)
    const thread = local ?? newThread(record)
    // One that was put away comes back with what it already said.
    const returned = !local && !quiet && record.messages.length > 1
    const grew = record.messages.length > thread.count
    if (local && local.resolved !== record.resolved) {
      thread.collapsed = thread.panelCollapsed = record.resolved
    } else if (local && grew && !record.resolved) {
      thread.collapsed = thread.panelCollapsed = false
    }
    const agentReplied = (local || returned) && grew && record.messages.at(-1).from === 'assistant'
    thread.file = record.file
    thread.drawing = record.drawing
    // An ephemeral status keeps its place until the agent's next message.
    const status = local?.messages.find(m => m.ephemeral)
    const answered = record.messages.slice(thread.count).some(m => m.from === 'assistant')
    thread.messages = status && !answered ? record.messages.toSpliced(status.after, 0, status) : record.messages
    thread.resolved = record.resolved
    thread.count = record.messages.length
    threads.set(record.id, thread)
    if (!quiet) earlier.takeBack(thread.id)
    // One the agent starts on code waits to be found, and leaves what the reviewer is reading in place.
    const waits = !local && !returned && !quiet && isFromAgent(record)
    const diff = diffOf(thread)
    const show = () => {
      if (local) renderThread(thread)
      else if (!quiet && diff.isHidden(thread)) diff.redraw()
      else placeThread(thread)
    }
    if (waits) worktrees.holdPlaces(show)
    else show()
    if (waits) markTab(thread)
    if (quiet) return
    onChange()
    earlier.render()
    if (agentReplied || (!local && !waits && (!thread.file || views.shown() !== thread.dir)) || (grew && thread.drawing)) reveal(thread)
  }

  const isFromAgent = ({ file, messages }) => Boolean(file) && messages[0].from === 'assistant'

  function markTab(thread) {
    if (diffOf(thread).has(thread.file) && !tabComments.isShowing(thread)) views.mark(thread.dir)
  }

  function dropThread({ id, el, tabEl, bubble }) {
    for (const part of [el, tabEl, bubble]) part?.remove()
    threads.delete(id)
  }

  // --- Where threads go ---

  // Puts a thread in the diff, or records why it can't go there. As on GitHub,
  // only the panel shows outdated threads.
  function placeThread(thread) {
    if (thread.drawing) return placeUnderDrawing(thread)
    thread.el?.remove()
    thread.unmark?.()
    thread.bubble?.remove()
    thread.bubble = null
    if (!thread.file) {
      thread.where = 'general'
      return
    }
    // A line of another version of the file has no place in the diff.
    const diff = diffOf(thread)
    const top = isFixed(thread.target) ? null : diff.topRow(thread.file)
    if (!top) {
      thread.where = 'gone'
      return
    }
    const row = thread.target && diff.locateRange(thread.file, thread.target)?.at(-1)
    if (thread.target && !row) {
      thread.where = 'outdated'
      return
    }
    thread.where = row ? 'line' : 'file'
    if (row && minimized) {
      thread.bubble = cards.bubble(thread)
      row.querySelector('td:not(.d2h-code-linenumber) .d2h-code-line')?.append(thread.bubble)
      if (!thread.shown) return
    }
    if (!thread.el) {
      const { tr } = commentRow('comment-thread-row')
      tr.dataset.threadId = thread.id
      tr.addEventListener('mouseenter', () => { thread.unmark = markCommenting(rangeRows(thread), 'mg-in-range') })
      tr.addEventListener('mouseleave', () => thread.unmark?.())
      thread.el = tr
    }
    tintGutter(thread.el.firstChild, row)
    // Attached first, so a reply box being typed in can take focus back.
    if (row) row.after(thread.el)
    else top.before(thread.el)
    renderThread(thread)
  }

  function placeUnderDrawing(thread) {
    thread.where = 'drawing'
    if (thread.el) return
    thread.el = document.createElement('div')
    thread.el.dataset.threadId = thread.id
    thread.el.append(document.createElement('div'))
    tabComments.addThread(thread.drawing.id, thread.el)
    renderThread(thread)
  }

  // Made once a tab shows the thread's line, and kept after that.
  function tabCard(thread) {
    if (!thread.tabEl) {
      thread.tabEl = document.createElement('div')
      tabComments.addCard(thread.tabEl)
      cards.mount(thread, 'inline', thread.tabEl)
    }
    return thread.tabEl
  }

  // The rows a placed range thread covers, for showing its range on hover.
  function rangeRows(thread) {
    return thread.target?.start ? diffOf(thread).locateRange(thread.file, thread.target) ?? [] : []
  }

  function renderThread(thread) {
    if (thread.where === 'earlier') return cards.mount(thread, 'earlier', thread.el)
    if (thread.bubble) {
      const fresh = cards.bubble(thread)
      thread.bubble.replaceWith(fresh)
      thread.bubble = fresh
    }
    if (thread.el) cards.mount(thread, 'inline', thread.el.lastChild)
    if (thread.tabEl) cards.mount(thread, 'inline', thread.tabEl)
  }

  function redraw(thread) {
    renderThread(thread)
    if (thread.where !== 'earlier') onChange()
  }

  function toggleThread(thread) {
    thread.shown = !thread.shown
    placeThread(thread)
    onChange()
  }

  // --- Going to a thread ---

  // Bring a thread into view when the agent answers, wherever it lives.
  function reveal(thread) {
    if (thread.where === 'drawing' && thread.drawing.id === views.shown()) {
      thread.el.scrollIntoView({ block: 'end' })
      return
    }
    const inTab = tabComments.isShowing(thread)
    if ((thread.where === 'line' || inTab) && minimized && !thread.shown) toggleThread(thread)
    if (inTab) return
    if ((thread.where === 'line' || thread.where === 'file') && views.shown() === thread.dir) return
    showInPanel(thread.id)
  }

  // Goes to a thread in the diff, or for a file outside it, to a drawing that shows the line.
  function goTo(thread) {
    if (thread.where === 'drawing') {
      tabComments.goTo(thread)
      thread.collapsed = false
      renderThread(thread)
      reveal(thread)
      onGoTo()
      return
    }
    if (thread.where === 'gone' && thread.target) {
      thread.collapsed = false
      if (minimized && !thread.shown) toggleThread(thread)
      renderThread(thread)
      tabComments.goTo(thread)
      onGoTo()
    }
    if (thread.where !== 'line' && thread.where !== 'file') return
    if (minimized && !thread.shown) {
      thread.shown = true
      placeThread(thread)
    }
    views.show(thread.dir)
    diffOf(thread).openFile(thread.file)
    thread.collapsed = false
    renderThread(thread)
    thread.el?.scrollIntoView({ block: 'center', behavior: 'instant' })
    onGoTo()
  }

  // Back to the list to be answered. The server brings it back for good once the reply is sent.
  function replyToEarlier(thread) {
    // Its card is only a copy, and stays there until the list is loaded again.
    const shown = threads.get(thread.id)
    if (shown) {
      shown.reply ??= { text: '', view: 'panel' }
      redraw(shown)
      return showInPanel(shown.id)
    }
    Object.assign(thread, { el: null, count: thread.messages.length, reply: { text: '', view: 'panel' }, panelCollapsed: false })
    threads.set(thread.id, thread)
    placeThread(thread)
    onChange()
    earlier.render()
    showInPanel(thread.id)
  }

  function place(these) {
    for (const thread of these) placeThread(thread)
    onChange()
  }

  return {
    all,
    /** Those on a folder of the review. */
    in: threadsIn,
    has: (id) => threads.has(id),
    /** Takes the server's record of a thread that is new, or has changed. */
    apply: (record) => applyThread(record),

    /**
     * Takes the server's full set, as on a page load, a reconnect or a commit. A
     * thread being replied to stays until the reply is sent or cancelled. `mark`
     * says to mark the tabs of those the agent started while the page was away.
     */
    load(records, commits, { mark = false } = {}) {
      const started = mark ? records.filter((record) => isFromAgent(record) && !threads.has(record.id) && !earlier.has(record.id)) : []
      earlier.set(commits)
      const ids = new Set(records.map(r => r.id))
      for (const thread of all()) {
        if (ids.has(thread.id)) continue
        if (thread.reply && isPutAway(thread)) renderThread(thread)
        else dropThread(thread)
      }
      for (const record of records) applyThread(record, { quiet: true })
      for (const { id } of started) markTab(threads.get(id))
      onChange()
      earlier.render()
    },

    /** An ephemeral reply shows until the agent's final reply replaces it. */
    showReply(threadId, text, ephemeral) {
      const thread = threads.get(threadId)
      const message = { from: 'assistant', name: names.agent, text, ephemeral, after: thread?.count ?? 0, at: Date.now() }
      if (!thread) {
        // A thread the server has no record of, such as one from before a restart.
        applyThread({ id: threadId, dir: worktrees.current().dir, file: null, resolved: false, messages: [message] })
        return
      }
      thread.messages = [...thread.messages.filter(m => !m.ephemeral), message]
      thread.collapsed = thread.panelCollapsed = false
      redraw(thread)
      reveal(thread)
    },

    /**
     * Forgets a review that has gone, as its thread ids may mean others in the
     * next. An unsent reply goes to the outbox, so it can still be copied.
     */
    forget() {
      for (const thread of all()) {
        const text = thread.reply?.text.trim()
        if (text && !outbox.get(thread.reply.pending)) outbox.keep(text, replyLabel(thread))
        dropThread(thread)
      }
    },

    setNames: (agent, reviewer) => Object.assign(names, { agent, reviewer }),

    /** Takes the ids of the threads that say the agent hasn't picked them up. */
    setUnseen(ids) {
      const before = unseen
      unseen = new Set(ids)
      const changed = all().filter(({ id }) => before.has(id) !== unseen.has(id))
      if (changed.length === 0) return
      worktrees.holdPlaces(() => { for (const thread of changed) renderThread(thread) })
      onChange()
    },

    /** Puts a folder's threads in its diff, just drawn. */
    placeIn: (dir) => place(threadsIn(dir)),

    isMinimized: () => minimized,
    setMinimized(is) {
      minimized = is
      if (minimized) localStorage.setItem('marginalia-minimize', '1')
      else localStorage.removeItem('marginalia-minimize')
      for (const thread of all()) thread.shown = false
      place(all())
    },
    toggle(id) { if (threads.has(id)) toggleThread(threads.get(id)) },

    /** Draws the open replies again, as one can be written in the diff and carried on in a tab. */
    redrawReplies() {
      for (const thread of all()) if (thread.reply) renderThread(thread)
    },

    /** The paths of a folder's files -> how many unresolved threads each has. */
    countByFile(dir) {
      const counts = new Map()
      for (const { file, resolved } of threadsIn(dir)) {
        if (!file || resolved) continue
        const path = worktrees.get(dir).diff.shownPath(file)
        counts.set(path, (counts.get(path) ?? 0) + 1)
      }
      return counts
    },

    /** Draws a thread's card for the Comments panel. */
    mountInPanel: (thread, host) => cards.mount(thread, 'panel', host),

    /** Draws the card of a thread that was put away. */
    earlierCard(record) {
      const thread = Object.assign(newThread(record), { where: 'earlier', el: document.createElement('div') })
      renderThread(thread)
      return thread.el
    },

    /** The threads on a version of a file, for a drawing that shows it. */
    onCode(source) {
      return all().map((thread) => ({ thread, lines: tabComments.linesOf(thread, source) })).filter(({ lines }) => lines).map(({ thread, lines }) => ({
        id: thread.id,
        lines,
        card: minimized && !thread.shown ? null : tabCard(thread),
        ...(minimized && { bubble: cards.bubble(thread).outerHTML })
      }))
    }
  }
}
