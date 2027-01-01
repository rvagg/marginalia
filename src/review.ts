import { randomBytes } from 'node:crypto'
import type { WebSocket } from 'ws'
import { CommentMailbox } from './comments.js'
import { DrawingBoard } from './drawings.js'
import { LiveDiff, type DiffHost, type FirstDiff } from './live-diff.js'
import { watchPickup, type Pickup } from './pickup.js'
import { ThreadLog } from './threads.js'

interface ReviewOptions {
  /** The folder it's of until it's opened on one. */
  projectDir: string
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
 * A session's review: its diff, threads, drawings and waiting comments, and
 * the pages showing it. Opening it again starts it afresh, but its threads,
 * drawings and comments are numbered on from the last, so that an id from
 * before names nothing.
 */
export class Review implements DiffHost {
  readonly clients = new Set<WebSocket>()
  readonly mailbox = new CommentMailbox()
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
  /** Empty until the review is opened. */
  diff: LiveDiff
  pickup: Pickup = { ask: false, unseen: [] }
  /** Grants browsers on other machines access; see access.ts. */
  token = ''
  /** Names one opening. A page that reconnects to another keeps its unsent drafts. */
  instance = ''
  /** The agent's name for the session, for a user with several. */
  title = ''
  /** Heads the reviewer's comments, when this machine knows their name. */
  reviewer: string | null = null

  constructor({ projectDir, session, noteActivity }: ReviewOptions) {
    this.diff = new LiveDiff(this, { projectDir, base: undefined, diff: '', from: '' })
    this.session = session
    this.noteActivity = noteActivity
    this.setAsk = watchPickup(this.mailbox, pickup => {
      this.pickup = pickup
      this.broadcast({ type: 'pickup', ...pickup })
    }).setAsk
  }

  open({ reviewer, token, title = this.title, ...diff }: Opening): void {
    this.mailbox.clear()
    this.threads.clear()
    this.drawings.clear()
    this.received.clear()
    this.instance = randomBytes(9).toString('base64url')
    // Two starts at once can open it twice in a row, and this one would go on sending its diff to the pages.
    this.diff.close()
    this.diff = new LiveDiff(this, diff)
    this.reviewer = reviewer
    this.token = token
    this.title = title
  }

  /** Let go of every page and waiting command. The pages hear `why`, if given, before their connections close. */
  close(why?: string): void {
    this.diff.close()
    if (why) this.broadcast({ type: 'stopped', why })
    for (const ws of this.clients) {
      // A submission still arriving would reach the agent unacknowledged; the page keeps it as unsent.
      ws.removeAllListeners('message')
      ws.close()
    }
    this.clients.clear()
    this.mailbox.endWaits(`The review of ${this.diff.projectDir} has stopped${why ? ' ' + why : ''}. Don't run this command again.`)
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

  setTitle(title: string): void {
    this.title = title
    this.broadcast({ type: 'title', title })
  }
}
