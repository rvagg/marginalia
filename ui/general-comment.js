import { showSendState } from './outbox.js'

/**
 * The bar under everything else, for a comment on nothing in particular.
 * @param {HTMLElement} bar
 * @param {ReturnType<typeof import('./outbox.js').createOutbox>} outbox
 * @param {() => string | undefined} currentDir the folder that what's on show is from, once that's known
 */
export function createGeneralComment(bar, outbox, currentDir) {
  const input = bar.querySelector('input')
  const button = bar.querySelector('button')
  let pending = null

  function submit() {
    const text = input.value.trim()
    if (!text) return
    const dir = currentDir()
    pending = outbox.submitFrom(pending, text, (t) => ({ type: 'general', dir: dir ?? currentDir(), text: t }), 'General comment', (entry) => {
      if (entry.id !== pending) return
      if (entry.state === 'sent') {
        pending = null
        input.value = ''
      }
      const { locked, busy } = showSendState(bar, entry)
      input.readOnly = locked
      button.disabled = busy
    })
  }

  input.addEventListener('input', () => {
    outbox.revise(pending, input.value.trim())
    showSendState(bar, outbox.get(pending))
  })
  button.addEventListener('click', submit)
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      submit()
    }
  })

  return { hasText: () => input.value.trim() !== '' }
}
