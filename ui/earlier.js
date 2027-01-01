// The threads that commits put away, in the Comments panel under Earlier. They
// are listed by commit, and fetched when the reviewer opens that.

import { escapeHtml } from './dom.js'
import { ICON_CHEVRON } from './icons.js'

/**
 * @param {object} options
 * @param {HTMLDetailsElement} options.fold
 * @param {(path: string) => Promise<Response>} options.fetchApi
 * @param {(id: string) => boolean} options.isOnShow whether a thread is back among the others, as while it's being replied to
 * @param {(record: object) => HTMLElement} options.card draws a thread from its record
 */
export function createEarlier({ fold, fetchApi, isOnShow, card }) {
  const list = fold.querySelector('#earlier-commits')
  // Latest first, each with the IDs of its threads.
  let commits = []
  // A commit's fold -> its latest request, as an older one can finish after it.
  const requests = new WeakMap()

  function render() {
    const listed = commits
      .map((commit) => ({ ...commit, threads: commit.threads.filter((id) => !isOnShow(id)) }))
      .filter((commit) => commit.threads.length)
    const count = listed.reduce((sum, commit) => sum + commit.threads.length, 0)
    fold.classList.toggle('hidden', !count)
    fold.querySelector('.mg-counter').textContent = count

    const folds = new Map([...list.children].map((fold) => [fold.dataset.commit, fold]))
    list.replaceChildren(...listed.map((commit) => {
      const fold = folds.get(commit.hash) ?? commitFold(commit)
      const ids = commit.threads.join()
      if (fold.dataset.threads !== ids) {
        fold.dataset.threads = ids
        fold.querySelector('.mg-counter').textContent = commit.threads.length
        if (fold.open) void showThreads(fold)
      }
      return fold
    }))
  }

  function commitFold({ hash, subject }) {
    const fold = document.createElement('details')
    fold.className = 'mg-fold'
    fold.dataset.commit = hash
    fold.innerHTML = `<summary title="${escapeHtml(subject)}">${ICON_CHEVRON}<span class="mg-commit-subject">${escapeHtml(subject)}</span>` +
      `<span class="mg-commit-hash">${hash.slice(0, 7)}</span><span class="mg-counter"></span></summary><div class="mg-earlier-threads"></div>`
    fold.addEventListener('toggle', () => { if (fold.open) void showThreads(fold) })
    return fold
  }

  async function showThreads(commitFold) {
    const cards = commitFold.querySelector('.mg-earlier-threads')
    const request = fetchThreads(commitFold.dataset.commit)
    requests.set(commitFold, request)
    const records = await request.catch(() => null)
    if (requests.get(commitFold) !== request) return
    if (records) cards.replaceChildren(...records.filter(({ id }) => !isOnShow(id)).map(card))
    else cards.textContent = "Couldn't load these. Close this and open it again to retry."
  }

  async function fetchThreads(hash) {
    const res = await fetchApi(`/api/earlier/${hash}`)
    if (!res.ok) throw new Error(res.statusText)
    return (await res.json()).threads
  }

  fold.firstElementChild.insertAdjacentHTML('afterbegin', ICON_CHEVRON)
  fold.addEventListener('toggle', () => {
    if (!fold.open) return
    // The latest is the likeliest to be wanted.
    if (!list.querySelector('[open]')) list.firstElementChild.open = true
    fold.scrollIntoView({ block: 'start' })
  })

  return {
    render,
    isEmpty: () => commits.length === 0,
    /** Whether a commit put a thread away, even if it is on show to be replied to. */
    has: (id) => commits.some((commit) => commit.threads.includes(id)),
    set(latest) { commits = latest },
    /** A new message brought a thread back. */
    takeBack(id) {
      for (const commit of commits) commit.threads = commit.threads.filter((other) => other !== id)
    }
  }
}
