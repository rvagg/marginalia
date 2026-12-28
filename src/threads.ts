export interface ThreadMessage {
  from: 'user' | 'assistant'
  text: string
  at: number
  /** The agent's display name when it replied. */
  name?: string
  /** A drawing the agent made for the thread, which the message links to in place of text. */
  drawing?: { id: string, title: string }
}

export interface Thread {
  id: string
  /** Null for a general comment. */
  file: string | null
  side?: string
  /** The browser's line anchor, kept as sent so a reload can place the thread. */
  anchor?: unknown
  /** The commit whose version of the file the line is in, when that isn't one of the diff's. */
  commit?: string
  /** When the copy the line is in was kept, for a comment on one. */
  keptAt?: number
  /** A range's first line, as the browser anchored it; anchor is its last. */
  start?: unknown
  /** The text of a range's lines. */
  code?: string
  /** The drawing a comment was made on, as a whole. Its file is null. */
  drawing?: { id: string, title: string }
  resolved: boolean
  messages: ThreadMessage[]
}

export type NewThread = Pick<Thread, 'file' | 'side' | 'anchor' | 'commit' | 'keptAt' | 'start' | 'code' | 'drawing'>

/**
 * Every review thread for the session, so a reload or another tab shows the
 * same conversation. Either side starts one. Only the reviewer resolves a
 * thread; any new message reopens it.
 */
export class ThreadLog {
  #threads = new Map<string, Thread>()
  /** Counts on through a restart, so that an id from the review before names nothing. */
  #count = 0

  open(thread: NewThread, message: ThreadMessage): Thread {
    const opened: Thread = { id: `t_${++this.#count}`, ...thread, resolved: false, messages: [message] }
    this.#threads.set(opened.id, opened)
    return opened
  }

  add(id: string, message: ThreadMessage): Thread | undefined {
    const thread = this.#threads.get(id)
    if (!thread) return undefined
    thread.messages.push(message)
    thread.resolved = false
    return thread
  }

  /** Link a drawing from a thread, once for each time the reviewer writes there. */
  addDrawing(id: string, message: ThreadMessage & Required<Pick<ThreadMessage, 'drawing'>>): Thread | undefined {
    const messages = this.#threads.get(id)?.messages ?? []
    const answer = messages.slice(messages.findLastIndex(m => m.from === 'user') + 1)
    if (answer.some(m => m.drawing?.id === message.drawing.id)) return undefined
    return this.add(id, message)
  }

  get(id: string): Thread | undefined {
    return this.#threads.get(id)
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
