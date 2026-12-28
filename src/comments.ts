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

export class CommentMailbox {
  #comments: PendingComment[] = []
  #nextMessageId = 0
  #waits: Array<(text: string) => void> = []
  #lastHandedOver = 0
  #waitedOn = false

  /** Whether a command is waiting for comments. */
  get waiting(): boolean {
    return this.#waits.length > 0
  }

  /** Whether a command has waited in this review, which makes that the way its comments are delivered. */
  get waitedOn(): boolean {
    return this.#waitedOn
  }

  add(comment: PendingComment): PendingComment {
    const pending = {
      content: comment.content,
      meta: { ...comment.meta, message_id: String(++this.#nextMessageId) }
    }
    this.#comments.push(pending)
    this.#handOver()
    return pending
  }

  /**
   * Wait for new comments, then pass them to `done` as text. Comments that an
   * earlier wait already received don't count as new. If several waits are
   * open, only the latest gets the comments, so the agent isn't woken twice for
   * the same one. Comments stay in the mailbox until the agent replies to them.
   * Returns a function that cancels the wait.
   */
  wait(done: (text: string) => void): () => void {
    this.#waitedOn = true
    this.#waits.push(done)
    this.#handOver()
    return () => { this.#waits = this.#waits.filter(wait => wait !== done) }
  }

  /** End every wait with a reason, as when the review stops. */
  endWaits(why: string): void {
    for (const done of this.#waits.splice(0)) done(why)
  }

  #handOver(): void {
    const fresh = this.#comments.filter(comment => Number(comment.meta.message_id) > this.#lastHandedOver)
    if (fresh.length === 0) return
    const done = this.#waits.pop()
    if (!done) return
    this.#lastHandedOver = this.#nextMessageId
    done(`${formatComments(fresh)}\n\nOnce you have replied, run the same command again in the background to wait for more.`)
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
    this.#waitedOn = false
  }
}
