import { randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { WebSocket } from 'ws'
import { CommentMailbox } from './comments.js'
import { DrawingBoard } from './drawings.js'
import { LiveDiff, type DiffHost, type FirstDiff } from './live-diff.js'
import { watchPickup, type Pickup } from './pickup.js'
import { ThreadLog } from './threads.js'
import type { Worktree } from './worktrees.js'

interface ReviewOptions {
  session: string | null
  noteActivity: () => void
}

/** What a review opens on. Without a title it keeps the one it had. */
interface Opening extends FirstDiff {
  reviewer: string | null
  token: string
  title: string | undefined
}

/**
 * A session's review: a diff for each of its folders, its threads, drawings and
 * waiting comments, and the pages showing it. Opening it again starts it afresh, but its threads,
 * drawings and comments are numbered on from the last, so that an id from
 * before names nothing.
 */
export class Review implements DiffHost {
  readonly clients = new Set<WebSocket>()
  readonly mailbox = new CommentMailbox(() => this.diffs.size > 1)
  readonly threads = new ThreadLog()
  readonly drawings = new DrawingBoard()
  /** The client_ids of handled submissions, so that one sent again is acknowledged but not repeated. */
  readonly received = new Set<string>()
  /** The ID of the agent's session, when its client passes one. */
  readonly session: string | null
  /** Called for whatever shows that the reviewer or the agent is still there; see idle-stop.ts. */
  readonly noteActivity: () => void
  /** Takes whether the agent has to be asked before it sees a comment. */
  readonly setAsk: (ask: boolean) => void
  /** Each open folder's, by the top of its repository, in the order they were opened. Empty until the review is opened. */
  readonly diffs = new Map<string, LiveDiff>()
  /** Every worktree of its folders' repositories, open or not, as last seen. */
  worktrees: Worktree[] = []
  pickup: Pickup = { ask: false, unseen: [] }
  /** Grants browsers on other machines access; see access.ts. */
  token = ''
  /** Names one opening. A page that reconnects to another keeps its unsent drafts. */
  instance = ''
  /** The agent's name for the session, for a user with several. */
  title = ''
  /** Heads the reviewer's comments, when this machine knows their name. */
  reviewer: string | null = null

  constructor({ session, noteActivity }: ReviewOptions) {
    this.session = session
    this.noteActivity = noteActivity
    this.setAsk = watchPickup(this.mailbox, pickup => {
      this.pickup = pickup
      this.broadcast({ type: 'pickup', ...pickup })
    }).setAsk
  }

  open({ reviewer, token, title = this.title, ...first }: Opening): LiveDiff {
    this.mailbox.clear()
    this.threads.clear()
    this.drawings.clear()
    this.received.clear()
    this.instance = randomBytes(9).toString('base64url')
    // One that couldn't be served was never closed.
    for (const diff of this.diffs.values()) diff.close()
    this.diffs.clear()
    this.worktrees = []
    this.reviewer = reviewer
    this.token = token
    this.title = title
    return this.add(first)
  }

  /** Open another folder beside those that are. */
  add(first: FirstDiff): LiveDiff {
    const diff = new LiveDiff(this, first)
    this.diffs.set(diff.projectDir, diff)
    this.broadcast({ type: 'folder', ...diff.record() })
    return diff
  }

  /** The open folders, in words. */
  get folders(): string {
    return new Intl.ListFormat('en').format(this.diffs.keys())
  }

  /** Let go of every page and waiting command. The pages hear `why`, if given, before their connections close. */
  close(why?: string): void {
    for (const diff of this.diffs.values()) diff.close()
    if (why) this.broadcast({ type: 'stopped', why })
    for (const ws of this.clients) {
      // A submission still arriving would reach the agent unacknowledged; the page keeps it as unsent.
      ws.removeAllListeners('message')
      ws.close()
    }
    this.clients.clear()
    this.mailbox.endWaits(`The review of ${this.folders} has stopped${why ? ' ' + why : ''}. Don't run this command again.`)
  }

  hasPage(): boolean {
    return this.clients.size > 0
  }

  /** Send a message to every page. */
  broadcast(msg: Record<string, unknown>): void {
    const data = JSON.stringify(msg)
    for (const client of this.clients) {
      if (client.readyState === client.OPEN) client.send(data)
    }
  }

  setWorktrees(worktrees: Worktree[]): void {
    if (isDeepStrictEqual(worktrees, this.worktrees)) return
    this.worktrees = worktrees
    this.broadcast({ type: 'worktrees', worktrees })
  }

  setTitle(title: string): void {
    this.title = title
    this.broadcast({ type: 'title', title })
  }
}
