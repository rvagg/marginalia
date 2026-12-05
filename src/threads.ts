export interface ThreadMessage {
  from: 'user' | 'assistant'
  text: string
  at: number
  /** The agent's display name when it replied. */
  name?: string
}

export interface Thread {
  id: string
  /** Null for a general comment. */
  file: string | null
  side?: string
  /** The browser's line anchor, kept as sent so a reload can place the thread. */
  anchor?: unknown
  /** A range's first line, as the browser anchored it; anchor is its last. */
  start?: unknown
  /** The text of a range's lines. */
  code?: string
  resolved: boolean
  messages: ThreadMessage[]
}

export type NewThread = Pick<Thread, 'id' | 'file' | 'side' | 'anchor' | 'start' | 'code'>

/**
 * Every review thread for the session, so a reload or another tab shows the
 * same conversation. Only the reviewer resolves a thread; any new message
 * reopens it.
 */
export class ThreadLog {
  #threads = new Map<string, Thread>()

  open(thread: NewThread, text: string, at = Date.now()): Thread {
    const opened: Thread = { ...thread, resolved: false, messages: [{ from: 'user', text, at }] }
    this.#threads.set(thread.id, opened)
    return opened
  }

  add(id: string, message: ThreadMessage): Thread | undefined {
    const thread = this.#threads.get(id)
    if (!thread) return undefined
    thread.messages.push(message)
    thread.resolved = false
    return thread
  }

  setResolved(id: string, resolved: boolean): Thread | undefined {
    const thread = this.#threads.get(id)
    if (!thread) return undefined
    thread.resolved = resolved
    return thread
  }

  list(): Thread[] {
    return [...this.#threads.values()]
  }

  clear(): void {
    this.#threads.clear()
  }
}
