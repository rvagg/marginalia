import { run } from './commands.js'
import type { CommentMailbox } from './comments.js'

/** The name that Codex gives in the MCP handshake. */
export const CODEX_CLIENT = 'codex-mcp-client'

// Codex takes this for something its user typed, so it may say only what the reviewer has done.
// Their words would show in the process list, and may be too long for a command.
const MESSAGE = 'I commented in marginalia. Call poll_comments and answer there.'
// An agent is waiting to hear how its comments will arrive.
const CHECK_TIMEOUT_MS = 2000

/** Wakes a Codex session, once it's free, to fetch its comments. */
export class CodexWaker {
  /** The session's thread. Codex names it in every tool call, and starts a server for each, subagents' included. */
  thread: string | undefined
  readonly #mailbox: CommentMailbox
  readonly #onSent: (arrived: boolean) => void
  // The comment that the last message was sent for, unless that failed.
  #sentFor: number | undefined
  // Whether the last message to finish failed. One that's being sent may yet fail too.
  #failed = false
  // The newest comment that came while the thread was unknown.
  #missed: number | undefined

  /** Calls onSent with whether Codex took a message, unless there has been another since. */
  constructor(mailbox: CommentMailbox, onSent: (arrived: boolean) => void) {
    this.#mailbox = mailbox
    this.#onSent = onSent
  }

  /** Whether a comment will wake the session, as far as marginalia can tell. */
  async works(): Promise<boolean> {
    // Looks at the last message after the check, as it may fail while that runs.
    return this.thread !== undefined && await takesMessages() && !this.#failed
  }

  /** Wake the session for a new comment, unless it has yet to act on a message, or its thread is unknown. */
  async wake(): Promise<void> {
    const newest = this.#mailbox.unseen.at(-1)?.number
    if (this.thread === undefined) {
      this.#missed = newest
      return
    }
    // It fetches every comment at once, so it hasn't acted on a message while the comment it was for is unseen.
    if (newest === undefined || this.#isUnseen(this.#sentFor)) return

    this.#sentFor = newest
    const arrived = await sendMessage(this.thread)
    if (this.#sentFor !== newest) return
    if (!arrived) this.#sentFor = undefined
    this.#failed = !arrived
    this.#onSent(arrived)
  }

  /** Once the thread is known, wake the session for what came before, if it hasn't fetched that. */
  async catchUp(): Promise<void> {
    if (this.#isUnseen(this.#missed)) await this.wake()
  }

  #isUnseen(comment: number | undefined): boolean {
    return this.#mailbox.unseen.some(({ number }) => number === comment)
  }
}

/** Has Codex pass the message to a thread. Returns whether it took it. */
async function sendMessage(thread: string): Promise<boolean> {
  try {
    await run('codex', ['queue', '--thread', thread, '--message', MESSAGE])
    return true
  } catch (err) {
    process.stderr.write(`marginalia: couldn't tell Codex about a comment: ${err instanceof Error ? err.message : err}\n`)
    return false
  }
}

/** Whether the `codex` on this machine can pass a message to a session. */
async function takesMessages(): Promise<boolean> {
  try {
    const { stdout } = await run('codex', ['queue', '--help'], { timeout: CHECK_TIMEOUT_MS })
    // A Codex without the command prints its general help, and exits as if all were well.
    return stdout.includes('--thread')
  } catch {
    return false
  }
}
