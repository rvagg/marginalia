// The boxes that new comments are written in: under lines of the diff, at the
// top of a file, or on a drawing's tab. Those in the diff are drawn again with it.

import { escapeHtml } from './dom.js'
import { commentRow, tintGutter } from './draw-diff.js'
import { renderMarkdown } from './markdown.js'
import { showSendState } from './outbox.js'
import { markCommenting } from './pick-lines.js'
import { codeQuote, isFixed, lineLabel, lineName, plainLineLabel } from './targets.js'

// A box's element -> the box.
const boxes = new WeakMap()

/** The box an element is, if it is one. */
export const boxOf = (el) => boxes.get(el)

/**
 * The boxes for a folder of the review.
 * @param {object} options
 * @param {string} options.dir
 * @param {HTMLElement} options.container the diff's
 * @param {ReturnType<typeof import('./diff-view.js').createDiffView>} options.diff
 * @param {ReturnType<typeof import('./outbox.js').createOutbox>} options.outbox
 * @param {() => string} options.currentDir the folder that a general comment goes with
 */
export function createCommentBoxes({ dir, container, diff, outbox, currentDir }) {
  // Whether the review went on without the folder. Opened again, it may have other lines by then.
  let released = false
  // Drafts whose file left the diff, restored when it returns.
  let heldDrafts = []

  const inDiff = () => [...container.querySelectorAll('.comment-input-row')].map(boxOf)

  /**
   * Makes a box: for lines, for a file when there is no target, or for a
   * drawing, maybe on a line of its code. It's a row of the diff, unless it is
   * for a drawing or `apart` from the diff.
   */
  function createBox({ file = null, target = null, drawing = null, apart = drawing !== null }) {
    const { tr: el, gutter = null, cell } = apart ? block() : commentRow('comment-input-row')
    const title = () => target ? `Add a comment on ${lineLabel(target)}` : file ? 'Comment on file' : `Comment on "${escapeHtml(drawing.title)}"`
    cell.innerHTML = `
      <div class="mg-thread mg-comment-form">
        <div class="mg-thread-header">
          <span class="mg-thread-title">${title()}</span>
        </div>
        <div class="mg-thread-body mg-form-body">
          <div class="mg-tabs">
            <button type="button" class="mg-tab selected" data-action="write">Write</button>
            <button type="button" class="mg-tab" data-action="preview">Preview</button>
          </div>
          <textarea class="mg-textarea" rows="4" placeholder="${target ? 'Leave a comment' : `Comment on this ${file ? 'file' : 'tab'}`}"></textarea>
          <div class="mg-md mg-preview hidden"></div>
          <div class="comment-input-actions">
            <span class="mg-send-state" role="status"></span>
            <button type="button" class="mg-btn" data-action="cancel">Cancel</button>
            <button type="button" class="mg-btn mg-btn-primary" data-action="submit">Comment</button>
          </div>
        </div>
      </div>
    `

    const textarea = cell.querySelector('textarea')
    const preview = cell.querySelector('.mg-preview')
    const submitBtn = cell.querySelector('[data-action="submit"]')

    const box = {
      el,
      dir,
      file,
      target,
      drawing,
      textarea,
      // The client_id of this box's submission, until the server has it.
      pending: null,
      // The commented line changed or left the diff. Its line number no longer
      // names that code, so the comment goes to the file instead.
      changed: false,
      // Takes away the bar beside the box's lines.
      unmark: null,
      focus: () => textarea.focus(),
      tintFrom: (row) => tintGutter(gutter, row),
      markChanged,
      /** For a box on a tab's code, which isn't redrawn with the diff: its lines moved, or changed if null. */
      follow(moved) {
        markChanged(!moved)
        Object.assign(target, moved)
      },
      /** Away from its line, the box names the file and quotes the line. */
      setAway(away) {
        cell.querySelector('.mg-thread-title').innerHTML = away
          ? `<span class="mg-thread-file">${escapeHtml(file)}</span><span>${lineName(target)}</span>` : title()
        cell.querySelector('.mg-thread-code')?.remove()
        if (away && target) cell.querySelector('.mg-thread-header').insertAdjacentHTML('afterend', codeQuote(target))
      },
      /** The review restarted without the drawing. On a line of code, the box keeps to that. */
      leaveDrawing() {
        box.drawing = null
        if (target) box.setAway(true)
        else cell.querySelector('.mg-thread-title').textContent = 'General comment'
      },
      restore({ text, focused, selection, pending }) {
        textarea.value = text
        if (focused) {
          textarea.focus()
          textarea.setSelectionRange(...selection)
        }
        // A submission made from this box before the diff was drawn again.
        if (!outbox.get(pending)) return
        box.pending = pending
        outbox.takeOver(pending, compose, show)
      }
    }
    boxes.set(el, box)

    function markChanged(is = true) {
      if (is === box.changed) return
      box.changed = is
      if (!is) return cell.querySelector('.mg-label-outdated').remove()
      const note = document.createElement('span')
      note.className = 'mg-label mg-label-outdated'
      note.textContent = 'Outdated'
      note.title = 'The line changed or left the diff; this sends as a file comment'
      cell.querySelector('.mg-thread-header').append(note)
    }

    function close() {
      outbox.discard(box.pending)
      el.remove()
      box.unmark?.()
    }

    function compose(text) {
      const on = { dir: released ? currentDir() : dir, ...(box.drawing && { drawing: box.drawing.id }) }
      if (!file) return { type: 'general', text, ...on }
      const quoted = target && `\n\n\`\`\`\n${target.code ?? target.anchor.text}\n\`\`\``
      if (released) {
        const where = `${file} in ${dir}` + (target ? `, ${plainLineLabel(target)} when this was written` : '')
        return { type: 'general', text: `On ${where}:${quoted ?? ''}\n\n${text}`, ...on }
      }
      const path = isFixed(target) ? file : diff.shownPath(file)
      const onFile = (text) => ({ type: 'comment', dir, file: path, line: 0, side: 'right', text })
      if (!target) return onFile(text)
      if (box.changed) {
        const where = target.start ? `former lines ${target.start.anchor.line} to ${target.anchor.line}` : `former line ${target.anchor.line}`
        return onFile(`On ${where}:${quoted}\n\n${text}`)
      }
      return {
        type: 'comment', file: target.side === 'left' && !isFixed(target) ? diff.oldPath(path) : path,
        line: target.anchor.line, side: target.side, text, anchor: target.anchor,
        ...on,
        ...(target.commit && { commit: target.commit }),
        ...(target.base && { base: target.base }),
        ...(target.kept && { kept: true, kept_at: target.keptAt }),
        ...(target.start && { start_line: target.start.anchor.line, start_side: target.start.side, start: target.start, code: target.code })
      }
    }

    function show(entry) {
      if (entry.state === 'sent') return close()
      const { locked, busy } = showSendState(cell, entry)
      textarea.readOnly = locked
      submitBtn.disabled = busy
    }

    function submit() {
      const text = textarea.value.trim()
      if (!text) return
      const label = file ? file + (target ? ', ' + plainLineLabel(target) : '') : `Comment on "${drawing.title}"`
      box.pending = outbox.submitFrom(box.pending, text, compose, label, show)
    }

    textarea.addEventListener('input', () => {
      outbox.revise(box.pending, textarea.value.trim())
      showSendState(cell, outbox.get(box.pending))
    })

    function showTab(tab) {
      for (const t of cell.querySelectorAll('.mg-tab')) t.classList.toggle('selected', t.dataset.action === tab)
      textarea.classList.toggle('hidden', tab === 'preview')
      preview.classList.toggle('hidden', tab !== 'preview')
      if (tab === 'preview') preview.innerHTML = renderMarkdown(textarea.value.trim() || '_Nothing to preview_')
      else textarea.focus()
    }

    for (const t of cell.querySelectorAll('.mg-tab')) t.addEventListener('click', () => showTab(t.dataset.action))

    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit() }
      if (e.key === 'Escape') close()
    })

    submitBtn.addEventListener('click', submit)
    cell.querySelector('[data-action="cancel"]').addEventListener('click', close)
    return box
  }

  // What a row is in the diff, where there is no table to put one in.
  function block() {
    const el = document.createElement('div')
    el.className = 'comment-input-row'
    return { tr: el, cell: el }
  }

  function placeOnLines(box, rows) {
    box.tintFrom(rows.at(-1))
    rows.at(-1).after(box.el)
    box.unmark = markCommenting(rows)
  }

  return {
    createBox,
    /** The boxes in the diff, and the drafts waiting for their file to return to it. */
    inDiff: () => [...inDiff(), ...heldDrafts],
    hasHeldText: () => heldDrafts.some((draft) => draft.text.trim()),

    openOnLines(path, rows) {
      if (rows.at(-1).nextElementSibling?.classList.contains('comment-input-row')) return
      const target = diff.lineTarget(path, rows)
      if (!target) return
      const box = createBox({ file: path, target })
      placeOnLines(box, rows)
      box.focus()
    },

    openOnFile(path, firstRow) {
      // A file's comment box sits above its first line, among its file threads.
      for (let row = firstRow.previousElementSibling; row; row = row.previousElementSibling) {
        if (row.classList.contains('comment-input-row')) return row.querySelector('textarea')?.focus()
      }
      const box = createBox({ file: path })
      firstRow.before(box.el)
      box.focus()
    },

    /** Takes the drafts out of a diff that is about to be drawn again. */
    lift() {
      const drafts = [...heldDrafts, ...inDiff().map(({ file, target, textarea, pending }) => ({
        file,
        target,
        text: textarea.value,
        focused: document.activeElement === textarea,
        selection: [textarea.selectionStart, textarea.selectionEnd],
        pending
      }))]
      heldDrafts = []
      return drafts
    },

    /** Puts drafts back in the diff now drawn, or holds those whose file it doesn't have. */
    place(drafts) {
      for (const draft of drafts) {
        const { file, target } = draft
        const rows = target && diff.locateRange(file, target)
        const top = rows ? null : diff.topRow(file)
        if (!rows && !top) {
          heldDrafts.push({ ...draft, focused: false })
          continue
        }
        const box = createBox({ file, target })
        if (rows) placeOnLines(box, rows)
        else {
          top.before(box.el)
          if (target) box.markChanged()
        }
        box.restore(draft)
      }
    },

    /** Gives up the drafts, as the review no longer has the folder. Each is in a box of its own, which names its lines. */
    release() {
      released = true
      return this.lift().filter(({ text }) => text.trim()).map((draft) => {
        const box = createBox({ file: draft.file, target: draft.target, apart: true })
        box.setAway(true)
        box.restore(draft)
        return box.el
      })
    },

    /** A submission arrived. It may have been made from a draft now held. */
    forgetSent(id) {
      heldDrafts = heldDrafts.filter((draft) => draft.pending !== id)
    }
  }
}
