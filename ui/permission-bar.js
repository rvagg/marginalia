/**
 * Asks the reviewer about a command that the agent wants to run.
 * @param {HTMLElement} bar
 * @param {(requestId: string, behavior: 'allow' | 'deny') => void} decide
 */
export function createPermissionBar(bar, decide) {
  let pending = null

  function dismiss() {
    pending = null
    bar.classList.add('hidden')
  }

  for (const [id, behavior] of [['permission-approve', 'allow'], ['permission-deny', 'deny']]) {
    bar.querySelector(`#${id}`).addEventListener('click', () => {
      if (!pending) return
      decide(pending, behavior)
      dismiss()
    })
  }

  return {
    show({ request_id: requestId, tool_name: tool, description }) {
      pending = requestId
      bar.querySelector('#permission-text').textContent = `Claude wants to run ${tool}: ${description}`
      bar.classList.remove('hidden')
    },
    /** It was answered elsewhere, or no longer matters. */
    dismiss
  }
}
