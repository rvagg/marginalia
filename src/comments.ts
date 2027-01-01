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

function numberOf(comment: PendingComment): number {
  return Number(comment.meta.message_id)
}

/** Takes the comments a wait was for and the number of the last, or without one, why the wait ended. */
export type WaitDone = (text: string, last?: number) => void

/** A comment the agent hasn't shown it has, the thread it's in, and when it was made. */
export interface UnseenComment {
  number: number
  thread: string
  at: number
}

/** A review's comments until the agent has them. Each keeps its folder, as `dir`, and says so if there are several by the time it's delivered. */
export class CommentMailbox {
  readonly #hasSeveralFolders: () => boolean
  /** Called when a comment arrives, is seen or leaves. */
  onChange: () => void = () => {}
  #comments: Array<PendingComment & { at: number }> = []
  #nextMessageId = 0
  #waits: Array<{ after: number, done: WaitDone }> = []
  // The last comment that may have gone to a channel, set when a command first waits and takes over.
  #lastChannelled: number | undefined
  // The last comment that was due a signal, and had one if it needed it.
  #signalled = 0
  // The last comment the agent has shown it has. It has every one before that too, as they go out in order.
  #seen = 0
  // The comments in the newest answer to a wait: those after one number, through another.
  #given = { after: 0, through: 0 }

  constructor(hasSeveralFolders = () => true) {
    this.#hasSeveralFolders = hasSeveralFolders
  }

  /** Comments as the agent gets them. */
  #outgoing(comments: PendingComment[]): PendingComment[] {
    if (this.#hasSeveralFolders()) return comments
    return comments.map(({ content, meta: { dir: _, ...meta } }) => ({ content, meta }))
  }

  /** Whether a command is waiting for comments. */
  get waiting(): boolean {
    return this.#waits.length > 0
  }

  /** Whether a command has waited in this review, which makes that the way its comments are delivered. */
  get waitedOn(): boolean {
    return this.#lastChannelled !== undefined
  }

  /** The comments the agent hasn't shown it has, oldest first. A comment sent to it may not have arrived. */
  get unseen(): UnseenComment[] {
    return this.#comments
      .filter(comment => numberOf(comment) > this.#seen)
      .map(comment => ({ number: numberOf(comment), thread: comment.meta.thread_id ?? '', at: comment.at }))
  }

  add(comment: PendingComment): PendingComment {
    const pending = {
      content: comment.content,
      meta: { ...comment.meta, message_id: String(++this.#nextMessageId) }
    }
    this.#comments.push({ ...pending, at: Date.now() })
    const newest = this.#waits.at(-1)
    if (newest && this.#answer(newest)) this.#waits.pop()
    this.onChange()
    return pending
  }

  /** Take the comments that are due a signal: those the agent hasn't seen, and that weren't taken before. Oldest first. */
  takeUnsignalled(): PendingComment[] {
    const after = Math.max(this.#signalled, this.#seen)
    this.#signalled = this.#nextMessageId
    return this.#outgoing(this.#comments.filter(comment => numberOf(comment) > after))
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
    this.#see(after)
    return () => { this.#waits = this.#waits.filter(other => other !== wait) }
  }

  /** End every wait with a reason, as when the review stops. */
  endWaits(why: string): void {
    for (const { done } of this.#waits.splice(0)) done(why)
  }

  /** Gives a wait the comments it is for. Returns false if there are none yet. */
  #answer({ after, done }: { after: number, done: WaitDone }): boolean {
    const fresh = this.#comments.filter(comment => numberOf(comment) > after)
    const [first, last] = [fresh[0], fresh.at(-1)]
    if (!first || !last) return false
    const repeated = numberOf(first) <= (this.#lastChannelled ?? 0)
    this.#given = { after, through: numberOf(last) }
    done(formatComments(this.#outgoing(fresh)) + (repeated ? '\n\nSome of this may have reached you already as a channel message. Answer each message_id once.' : ''), numberOf(last))
    return true
  }

  #see(through: number): void {
    this.#seen = Math.max(this.#seen, Math.min(through, this.#nextMessageId))
    this.onChange()
  }

  read(): string {
    this.#see(this.#nextMessageId)
    return formatComments(this.#outgoing(this.#comments))
  }

  drain(): string {
    const comments = this.#comments
    this.#comments = []
    this.onChange()
    return formatComments(this.#outgoing(comments))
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
    // Whatever came in the same answer as this one arrived with it.
    const { after, through } = this.#given
    this.#see(messageId > after && messageId <= through ? through : messageId)
  }

  clear(): void {
    this.#comments.length = 0
    this.#lastChannelled = undefined
    this.onChange()
  }
}
