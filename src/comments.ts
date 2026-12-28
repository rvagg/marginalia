export const COMMENTS_RESOURCE_URI = 'marginalia://comments/pending'

export interface PendingComment {
  content: string
  meta: Record<string, string>
}

export function escapeXmlText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

export function escapeXmlAttribute(value: string): string {
  return escapeXmlText(value).replaceAll('"', '&quot;')
}

function formatComments(comments: PendingComment[]): string {
  return comments.map(comment => {
    const attrs = Object.entries(comment.meta).map(([key, value]) => {
      const escaped = escapeXmlAttribute(value)
      return `${key}="${escaped}"`
    }).join(' ')
    const content = escapeXmlText(comment.content)
    return `<channel source="marginalia" ${attrs}>\n${content}\n</channel>`
  }).join('\n\n')
}

/** Takes the comments a wait was for and the number of the last, or without one, why the wait ended. */
export type WaitDone = (text: string, last?: number) => void

export class CommentMailbox {
  #comments: PendingComment[] = []
  #nextMessageId = 0
  #waits: Array<{ after: number, done: WaitDone }> = []
  // The last comment that may have gone to a channel, set when a command first waits and takes over.
  #lastChannelled: number | undefined

  /** Whether a command is waiting for comments. */
  get waiting(): boolean {
    return this.#waits.length > 0
  }

  /** Whether a command has waited in this review, which makes that the way its comments are delivered. */
  get waitedOn(): boolean {
    return this.#lastChannelled !== undefined
  }

  add(comment: PendingComment): PendingComment {
    const pending = {
      content: comment.content,
      meta: { ...comment.meta, message_id: String(++this.#nextMessageId) }
    }
    this.#comments.push(pending)
    const newest = this.#waits.at(-1)
    if (newest && this.#answer(newest)) this.#waits.pop()
    return pending
  }

  /**
   * Wait for a comment numbered above `after`, the last one the agent has
   * received. Only the agent's own request shows that: an answer can be lost
   * with the command that asked for it, and asking again gives it again. If
   * several waits are open, only the latest gets a new comment, so the agent
   * isn't woken twice for it. Comments stay in the mailbox until the agent
   * replies to them. Returns a function that cancels the wait.
   */
  wait(after: number, done: WaitDone): () => void {
    this.#lastChannelled ??= this.#nextMessageId
    const wait = { after, done }
    if (!this.#answer(wait)) this.#waits.push(wait)
    return () => { this.#waits = this.#waits.filter(other => other !== wait) }
  }

  /** End every wait with a reason, as when the review stops. */
  endWaits(why: string): void {
    for (const { done } of this.#waits.splice(0)) done(why)
  }

  /** Gives a wait the comments it is for. Returns false if there are none yet. */
  #answer({ after, done }: { after: number, done: WaitDone }): boolean {
    const number = (comment: PendingComment) => Number(comment.meta.message_id)
    const fresh = this.#comments.filter(comment => number(comment) > after)
    const [first, last] = [fresh[0], fresh.at(-1)]
    if (!first || !last) return false
    const repeated = number(first) <= (this.#lastChannelled ?? 0)
    done(formatComments(fresh) + (repeated ? '\n\nSome of this may have reached you already as a channel message. Answer each message_id once.' : ''), number(last))
    return true
  }

  read(): string {
    return formatComments(this.#comments)
  }

  drain(): string {
    const comments = this.#comments
    this.#comments = []
    return formatComments(comments)
  }

  acknowledgeThrough(threadId: string, messageId: number): void {
    let writeIndex = 0
    for (const comment of this.#comments) {
      const acknowledged = comment.meta.thread_id === threadId &&
        Number(comment.meta.message_id) <= messageId
      if (!acknowledged) {
        this.#comments[writeIndex++] = comment
      }
    }
    this.#comments.length = writeIndex
  }

  clear(): void {
    this.#comments.length = 0
    this.#lastChannelled = undefined
  }
}
