import { randomBytes } from 'node:crypto'
import type { WebSocket } from 'ws'
import { CommentMailbox } from './comments.js'
import { getCurrentDiff, type DiffResult, type WorkingDiff } from './diff.js'
import { DrawingBoard } from './drawings.js'
import { Shelf, type Placing } from './earlier.js'
import { broadcast, type WebState } from './http.js'
import { watchPickup, type Pickup } from './pickup.js'
import { createDiffPoller, type DiffPoller, type PollStatus, type ReviewDiff } from './poller.js'
import { ThreadLog } from './threads.js'

const POLL_MS = 500
// How long an agent's tab waits for the diff to catch up. Most take well under a second.
const DIFF_REFRESH_MS = 2000

interface ReviewOptions {
  projectDir: string
  session: string | null
  noteActivity: () => void
}

/** What a review opens on. Without a title it keeps the one it had. */
interface Opening extends WorkingDiff {
  projectDir: string
  base: string | undefined
  reviewer: string | null
  token: string
  title: string | undefined
}

/**
 * A session's review: its diff, threads, drawings and waiting comments, and
 * the pages showing it. Opening it again starts it afresh, but its threads,
 * drawings and comments are numbered on from the last, so that an id from
 * before names nothing.
 */
export class Review implements WebState {
  readonly clients = new Set<WebSocket>()
  readonly mailbox = new CommentMailbox()
  readonly threads = new ThreadLog()
  readonly drawings = new DrawingBoard()
  readonly received = new Set<string>()
  readonly session: string | null
  readonly noteActivity: () => void
  /** Takes whether the agent has to be asked before it sees a comment. */
  readonly setAsk: (ask: boolean) => void
  projectDir: string
  base: string | undefined
  lastDiff = ''
  diffFrom = ''
  pickup: Pickup = { ask: false, unseen: [] }
  poll: PollStatus = { everyMs: 0, error: null }
  token = ''
  instance = ''
  title = ''
  reviewer: string | null = null
  #poller: DiffPoller | undefined
  /** Where each diff puts the threads, kept apart from it because it goes to the page as it is. */
  readonly #placings = new WeakMap<ReviewDiff, Placing>()
  /** What stopped the last placing, so that it's logged only once. */
  #placingError: string | undefined
  #shelf = new Shelf({ diff: '', from: '', at: 0 })
  #baseRequest = 0

  constructor({ projectDir, session, noteActivity }: ReviewOptions) {
    this.projectDir = projectDir
    this.session = session
    this.noteActivity = noteActivity
    this.setAsk = watchPickup(this.mailbox, pickup => {
      this.pickup = pickup
      this.broadcast({ type: 'pickup', ...pickup })
    }).setAsk
  }

  open({ projectDir, base, diff, from, tree, reviewer, token, title = this.title }: Opening): void {
    this.mailbox.clear()
    this.threads.clear()
    this.drawings.clear()
    this.received.clear()
    this.instance = randomBytes(9).toString('base64url')
    this.projectDir = projectDir
    this.base = base
    this.lastDiff = diff
    this.diffFrom = from
    this.#shelf = new Shelf({ diff, from, tree, at: Date.now() })
    this.reviewer = reviewer
    this.token = token
    this.title = title
  }

  /** Keep the diff up to date while a page is open. */
  follow(): void {
    this.poll = { everyMs: POLL_MS, error: null }
    this.#poller = createDiffPoller({
      intervalMs: POLL_MS,
      getProjectDir: () => this.projectDir,
      getBase: () => this.base,
      getCurrentDiff: (dir, base) => this.#takeDiff(dir, base),
      getLastDiff: () => ({ diff: this.lastDiff, from: this.diffFrom }),
      hasMore: result => this.#placings.has(result),
      setLastDiff: result => {
        this.#keepDiff(result)
        this.noteActivity()
      },
      hasClients: () => this.clients.size > 0,
      broadcast: msg => { this.broadcast(msg) },
      log: msg => { process.stderr.write(msg) },
      onStatus: status => {
        this.poll = status
        this.broadcast({ type: 'poll', ...status })
      }
    })
    this.#poller.start()
  }

  /** Let go of every page and waiting command. The pages hear `why`, if given, before their connections close. */
  close(why?: string): void {
    this.#poller?.stop()
    this.#poller = undefined
    // Drops a base still being compared, which would land in the next review.
    this.#baseRequest++
    if (why) this.broadcast({ type: 'stopped', why })
    for (const ws of this.clients) {
      // A submission still arriving would reach the agent unacknowledged; the page keeps it as unsent.
      ws.removeAllListeners('message')
      ws.close()
    }
    this.clients.clear()
    this.mailbox.endWaits(`The review of ${this.projectDir} has stopped${why ? ' ' + why : ''}. Don't run this command again.`)
    this.lastDiff = ''
    this.diffFrom = ''
  }

  /** Send a message to every page. */
  broadcast(msg: Record<string, unknown>): void {
    broadcast(this, msg)
  }

  setTitle(title: string): void {
    this.title = title
    this.broadcast({ type: 'title', title })
  }

  /** Compare with another base. The latest request wins; an earlier one that finishes later is dropped. */
  async setBase(base: string | undefined): Promise<void> {
    const request = ++this.#baseRequest
    const result = await this.#takeDiff(this.projectDir, base)
    if (request !== this.#baseRequest) return
    this.base = base
    this.#keepDiff(result)
    this.broadcast({ type: 'diff', ...result, base: base ?? null })
    // Refresh the poll status, which may report the old base's failure.
    this.#poller?.kick()
  }

  /** The diff, brought up to date with the files unless that's slow. */
  async refreshDiff(): Promise<DiffResult> {
    await this.#poller?.refresh(DIFF_REFRESH_MS)
    return { diff: this.lastDiff, from: this.diffFrom }
  }

  describeDiff(): string {
    return `The diff compares the files in ${this.projectDir}, new ones included, with commit ${this.diffFrom.slice(0, 12)}, ${this.base ? `the merge-base of HEAD and ${this.base}` : 'the last commit'}.`
  }

  async #takeDiff(dir: string, base?: string): Promise<ReviewDiff> {
    const at = Date.now()
    const { diff, from, tree } = await getCurrentDiff(dir, base, this.#shelf.last)
    const now = { diff, from, tree, at }
    if (diff === this.lastDiff && from === this.diffFrom && this.#shelf.confirm(now)) return { diff, from }
    // Drawings show code from the diff's files, so the page needs both from the same moment.
    const code = diff === this.lastDiff ? undefined : await this.drawings.follow(dir)
    // Last, so that no other diff is kept between this and its own.
    const placing = await this.#shelf.place(dir, this.threads.all(), now).catch((err: Error) => {
      // The diff matters more, and the threads can wait for the next look.
      if (err.message !== this.#placingError) process.stderr.write(`marginalia: can't tell which threads were committed: ${err.message}\n`)
      this.#placingError = err.message
    })
    if (placing) this.#placingError = undefined
    const result = { diff, from, ...(code && { code }) }
    if (placing) this.#placings.set(result, placing)
    return result
  }

  #keepDiff(result: ReviewDiff): void {
    const { diff, from, code = {} } = result
    this.lastDiff = diff
    this.diffFrom = from
    this.drawings.update(code)

    const placing = this.#placings.get(result)
    if (placing && this.#shelf.keep(placing, this.threads.all())) this.broadcast({ type: 'threads', threads: this.threads.list(), earlier: this.threads.earlier() })
  }
}
