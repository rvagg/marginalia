import { currentBranch, getCurrentDiff, type DiffResult, type WorkingDiff } from './diff.js'
import type { DrawingBoard } from './drawings.js'
import { Shelf, type Placing } from './earlier.js'
import { createDiffPoller, type DiffPoller, type PollStatus, type ReviewDiff } from './poller.js'
import { fromHome } from './session.js'
import type { ThreadLog } from './threads.js'

const POLL_MS = 500
// How long an agent's tab waits for the diff to catch up. Most take well under a second.
const DIFF_REFRESH_MS = 2000

/** What a diff begins as. */
export interface FirstDiff extends WorkingDiff {
  projectDir: string
  base: string | undefined
  branch?: string | null
  /** Whether the user opened it, from the page. */
  byUser?: boolean
}

/** What a page shows a diff from. */
export interface DiffRecord {
  dir: string
  /** The folder as its user would write it. */
  path: string
  branch: string | null
  diff: string
  from: string
  base: string | null
  poll: PollStatus
}

/** The review a diff is in: what follows from the diff, and who sees it. */
export interface DiffHost {
  readonly threads: ThreadLog
  readonly drawings: DrawingBoard
  readonly noteActivity: () => void
  hasPage: () => boolean
  broadcast: (msg: Record<string, unknown>) => void
}

/**
 * The diff of one worktree against a base, kept up to date while a page is
 * open. The code in drawings and the places of threads follow from it, so each
 * new diff brings those up to date too.
 */
export class LiveDiff {
  readonly projectDir: string
  base: string | undefined
  text: string
  /** The commit, or empty tree, it starts from. */
  from: string
  /** The branch that's checked out, or null if there's none. */
  branch: string | null
  poll: PollStatus = { everyMs: POLL_MS, error: null }
  /** Whether the review has stopped. */
  closed = false
  readonly #byUser: boolean
  readonly #host: DiffHost
  readonly #poller: DiffPoller
  readonly #shelf: Shelf
  /** Where each diff puts the threads, kept apart from it because it goes to the page as it is. */
  readonly #placings = new WeakMap<ReviewDiff, Placing>()
  /** What stopped the last placing, so that it's logged only once. */
  #placingError: string | undefined
  #baseRequest = 0

  constructor(host: DiffHost, { projectDir, base, branch = null, byUser = false, diff, from, tree }: FirstDiff) {
    this.projectDir = projectDir
    this.base = base
    this.text = diff
    this.from = from
    this.branch = branch
    this.#byUser = byUser
    this.#host = host
    this.#shelf = new Shelf({ diff, from, tree, at: Date.now() })
    this.#poller = createDiffPoller({
      intervalMs: POLL_MS,
      getProjectDir: () => this.projectDir,
      getBase: () => this.base,
      getCurrentDiff: (_dir, base) => this.#take(base),
      getLastDiff: () => ({ diff: this.text, from: this.from }),
      hasMore: result => this.#placings.has(result) || result.branch !== this.branch,
      setLastDiff: result => {
        this.#keep(result)
        host.noteActivity()
      },
      hasClients: () => host.hasPage(),
      broadcast: msg => { this.#tell(msg) },
      log: msg => { process.stderr.write(msg) },
      onStatus: status => {
        this.poll = status
        this.#tell({ type: 'poll', ...status })
      }
    })
  }

  #tell(msg: Record<string, unknown>): void {
    this.#host.broadcast({ ...msg, dir: this.projectDir })
  }

  /** Keep up with the files while a page is open. */
  follow(): void {
    this.#poller.start()
  }

  /** Stop for good. A base still being compared is dropped, as its result would reach the next review's pages. */
  close(): void {
    this.closed = true
    this.#poller.stop()
    this.#baseRequest++
    this.text = ''
    this.from = ''
  }

  /** Compare with another base. The latest request wins; an earlier one that finishes later is dropped. */
  async setBase(base: string | undefined): Promise<void> {
    const request = ++this.#baseRequest
    const result = await this.#take(base)
    if (request !== this.#baseRequest) return
    this.base = base
    this.#keep(result)
    this.#tell({ type: 'diff', ...result, base: base ?? null })
    // Refresh the poll status, which may report the old base's failure.
    this.#poller.kick()
  }

  /** The diff, brought up to date with the files unless that's slow. */
  async refresh(): Promise<DiffResult> {
    await this.#poller.refresh(DIFF_REFRESH_MS)
    return { diff: this.text, from: this.from }
  }

  /** What a page that opens now starts from. */
  record(): DiffRecord {
    return { dir: this.projectDir, path: fromHome(this.projectDir), branch: this.branch, diff: this.text, from: this.from, base: this.base ?? null, poll: this.poll }
  }

  /** For the agent: what it compares, which the reviewer can change, and the folder's note. */
  describe(): string {
    const compared = `The diff compares the files in ${this.projectDir}, new ones included, with commit ${this.from.slice(0, 12)}, ${this.base ? `the merge-base of HEAD and ${this.base}` : 'the last commit'}.`
    return this.note === null ? compared : `${compared} ${this.note}`
  }

  /**
   * What the agent should know of a folder that the user opened, as it may never
   * have worked there. Null for one it opened itself. It gives only the facts:
   * told that another agent might be at work there, one refused an edit that it
   * was asked for.
   */
  get note(): string | null {
    if (!this.#byUser) return null
    return `The user opened this folder from the page, not you. It's on ${this.branch === null ? 'no branch' : `branch ${this.branch}`}.`
  }

  async #take(base: string | undefined): Promise<ReviewDiff> {
    const { threads, drawings } = this.#host
    const at = Date.now()
    const [{ diff, from, tree }, branch] = await Promise.all([getCurrentDiff(this.projectDir, base, this.#shelf.last), currentBranch(this.projectDir)])
    const now = { diff, from, tree, at }
    if (diff === this.text && from === this.from && this.#shelf.confirm(now)) return { diff, from, branch }
    // Drawings show code from the diff's files, so the page needs both from the same moment.
    const code = diff === this.text ? undefined : await drawings.follow(this.projectDir)
    // The review may have been opened again by now, with threads that this diff knows nothing of.
    if (this.closed) return { diff, from }
    // Last, so that no other diff is kept between this and its own.
    const placing = await this.#shelf.place(this.projectDir, threads.in(this.projectDir), now).catch((err: Error) => {
      // The diff matters more, and the threads can wait for the next look.
      if (err.message !== this.#placingError) process.stderr.write(`marginalia: can't tell which threads were committed: ${err.message}\n`)
      this.#placingError = err.message
    })
    if (placing) this.#placingError = undefined
    const result = { diff, from, branch, ...(code && { code }) }
    if (placing) this.#placings.set(result, placing)
    return result
  }

  #keep(result: ReviewDiff): void {
    const { threads, drawings } = this.#host
    const { diff, from, branch = null, code = {} } = result
    this.text = diff
    this.from = from
    this.branch = branch
    drawings.update(code)

    const placing = this.#placings.get(result)
    if (placing && this.#shelf.keep(placing, threads.in(this.projectDir))) this.#host.broadcast({ type: 'threads', threads: threads.list(), earlier: threads.earlier() })
  }
}
