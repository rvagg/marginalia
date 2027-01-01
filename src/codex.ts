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
  // The last message, and the comment that it was sent for.
  #last: { comment: number, failed: boolean } | undefined

  /** Calls onSent with whether Codex took a message, unless there has been another since. */
  constructor(mailbox: CommentMailbox, onSent: (arrived: boolean) => void) {
    this.#mailbox = mailbox
    this.#onSent = onSent
  }

  /** Whether a comment will wake the session, as far as marginalia can tell. */
  async works(): Promise<boolean> {
    // Looks at the last message after the check, as it may fail while that runs.
    return this.thread !== undefined && await takesMessages() && !this.#last?.failed
  }

  /** Wake the session if its thread is known, and it has comments to fetch and no message that it has yet to act on. */
  async wake(): Promise<void> {
    const { unseen } = this.#mailbox
    const newest = unseen.at(-1)
    const last = this.#last
    // It fetches every comment at once, so it hasn't acted on a message while the comment it was for is unseen.
    const waiting = last && !last.failed && unseen.some(({ number }) => number === last.comment)
    if (this.thread === undefined || !newest || waiting) return

    const message = { comment: newest.number, failed: false }
    this.#last = message
    try {
      await run('codex', ['queue', '--thread', this.thread, '--message', MESSAGE])
    } catch (err) {
      message.failed = true
      process.stderr.write(`marginalia: couldn't tell Codex about a comment: ${err instanceof Error ? err.message : err}\n`)
    }
    if (this.#last === message) this.#onSent(!message.failed)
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
