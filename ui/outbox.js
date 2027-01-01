// What the reviewer has sent and the server hasn't acknowledged.
//
// A comment, reply or general comment stays in its box until the server
// acknowledges it. A connection lost meanwhile leaves the outcome unknown:
// the server may have it. The box then stays locked, and sending again
// reuses the client_id, which the server handles once. Only a refusal or a
// restarted review frees the text for editing and a new submission.

import { copyToClipboard } from './dom.js'

// The server's cap on a comment's text, checked here so the reviewer hears at once.
const MAX_COMMENT_BYTES = 64 * 1024

/**
 * @typedef {object} Entry
 * @property {string} id its client_id
 * @property {string} text
 * @property {((text: string) => object) | null} compose builds the message
 * @property {string} label names it in a copy
 * @property {(entry: Entry) => void} view shows its progress in its box
 * @property {'sending' | 'unconfirmed' | 'failed' | 'sent'} state
 * @property {string | null} error
 */

/**
 * @param {object} options
 * @param {ReturnType<typeof import('./connection.js').createConnection>} options.connection
 * @param {HTMLElement} options.copyButton copies what wasn't sent; hidden while there is nothing
 * @param {(id: string) => void} options.onSent
 */
export function createOutbox({ connection, copyButton, onSent }) {
  const outbox = new Map()

  function submit(text, compose, label, view) {
    const entry = { id: newClientId(), text, compose, label, view, state: 'sending', error: null }
    outbox.set(entry.id, entry)
    // After the caller has kept the id, so its view recognises the entry.
    queueMicrotask(() => transmit(entry))
    return entry.id
  }

  function newClientId() {
    return [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('')
  }

  function transmit(entry) {
    const msg = { ...entry.compose(entry.text), client_id: entry.id }
    if (new TextEncoder().encode(msg.text).length > MAX_COMMENT_BYTES) {
      return settle(entry, 'failed', `the comment is over ${MAX_COMMENT_BYTES / 1024} KB`)
    }
    if (!connection.request(msg, () => entry.state !== 'sending')) return settle(entry, 'unconfirmed')
    entry.state = 'sending'
    entry.error = null
    entry.view(entry)
  }

  function settle(entry, state, error = null) {
    entry.state = state
    entry.error = error
    if (state === 'sent') {
      outbox.delete(entry.id)
      onSent(entry.id)
    }
    entry.view(entry)
    showUnsent()
  }

  function discard(id) {
    if (outbox.delete(id)) showUnsent()
  }

  const unsent = () => [...outbox.values()].filter((entry) => entry.state !== 'sending')

  function showUnsent() {
    const count = unsent().length
    copyButton.textContent = `Copy unsent (${count})`
    copyButton.classList.toggle('hidden', count === 0)
  }

  copyButton.addEventListener('click', () => {
    const text = unsent().map((entry) => `${entry.label}:\n\n${entry.text}`).join('\n\n---\n\n')
    copyToClipboard(text).then(() => {
      copyButton.textContent = 'Copied'
      setTimeout(showUnsent, 1500)
    }, () => {})
  })

  return {
    /** The entry with an id, until the server has it. */
    get: (id) => outbox.get(id),
    isEmpty: () => outbox.size === 0,
    /**
     * Sends a box's text, or its unconfirmed submission again under the same id.
     * @param {string | null} pending the id the box has kept
     * @returns {string} the id it should keep
     */
    submitFrom(pending, text, compose, label, view) {
      const entry = outbox.get(pending)
      if (entry?.state === 'unconfirmed') {
        transmit(entry)
        return pending
      }
      if (entry?.state === 'sending') return pending
      discard(pending)
      return submit(text, compose, label, view)
    },
    discard,
    /** An edit after a refusal is what a copy should carry; emptied, it's abandoned. */
    revise(id, text) {
      const entry = outbox.get(id)
      if (entry?.state !== 'failed') return
      if (text) entry.text = text
      else discard(id)
    },
    /** Shows a submission in another box, drawn in place of the one it was made from. */
    takeOver(id, compose, view) {
      const entry = outbox.get(id)
      Object.assign(entry, { compose, view })
      view(entry)
    },
    /** Takes the server's answer. */
    acknowledge(id, error) {
      const entry = outbox.get(id)
      if (entry) settle(entry, error ? 'failed' : 'sent', error)
    },
    /** The connection was lost, so what was on its way may or may not have arrived. */
    lose() {
      for (const entry of outbox.values()) {
        if (entry.state === 'sending') settle(entry, 'unconfirmed')
      }
    },
    /** Sends what was lost again, unless it was for a review that has gone. */
    resend(restarted) {
      for (const entry of outbox.values()) {
        if (entry.state !== 'unconfirmed') continue
        if (restarted) settle(entry, 'failed', 'the review restarted')
        else transmit(entry)
      }
    },
    /** Keeps text that can no longer be sent, so that it can still be copied. */
    keep(text, label) {
      const entry = { id: newClientId(), text, compose: null, label, view: () => {}, state: 'failed', error: 'the review restarted' }
      outbox.set(entry.id, entry)
      showUnsent()
    }
  }
}

/**
 * Shows a submission's progress in its box.
 * @param {HTMLElement} box
 * @param {Entry | undefined} entry
 * @returns {{ locked: boolean, busy: boolean }} the text can't change while the
 *   server may have it, and can't be sent while in flight
 */
export function showSendState(box, entry) {
  const el = box.querySelector('.mg-send-state')
  const state = entry?.state
  el.textContent = state === 'sending' ? 'Sending...'
    : state === 'unconfirmed' ? 'Not confirmed: disconnected'
      : state === 'failed' ? 'Not sent: ' + entry.error : ''
  el.classList.toggle('mg-send-failed', state === 'unconfirmed' || state === 'failed')
  return { locked: state === 'sending' || state === 'unconfirmed', busy: state === 'sending' }
}
