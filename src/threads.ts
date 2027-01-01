export interface ThreadMessage {
  from: 'user' | 'assistant'
  text: string
  at: number
  /** The agent's display name when it replied. */
  name?: string
  /** A drawing the agent made for the thread, which the message links to in place of text. */
  drawing?: { id: string, title: string }
}

/** A commit that a thread's code went into. */
export interface Commit {
  hash: string
  subject: string
  /** When it was written, in seconds. An amend or a rebase keeps this. */
  at: number
}

export interface Thread {
  id: string
  /** The folder whose diff it goes with. A general comment goes with the one that was on show. */
  dir: string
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
  /** The commit it was put away with, and whether it's back because the diff includes that commit. */
  earlier?: Commit & { back?: true }
  messages: ThreadMessage[]
}

export type NewThread = Pick<Thread, 'dir' | 'file' | 'side' | 'anchor' | 'commit' | 'keptAt' | 'start' | 'code' | 'drawing'>

/** The threads put away with one commit, by ID. */
export interface EarlierThreads extends Commit {
  threads: string[]
}

export function isPutAway({ earlier }: Thread): boolean {
  return earlier !== undefined && !earlier.back
}

/** Whether the reviewer had the last word and may expect an answer. */
export function isWaiting({ messages, resolved }: Thread): boolean {
  return messages.at(-1)?.from === 'user' && !resolved
}

/**
 * Every review thread for the session, so a reload or another tab shows the
 * same conversation. Either side starts one. Only the reviewer resolves a
 * thread; any new message reopens it. Once its code is committed a thread is
 * put away, until there's a new message or the diff includes the commit.
 */
export class ThreadLog {
  #threads = new Map<string, Thread>()
  /** Counts on through a restart, so that an id from the review before names nothing. */
  #count = 0
  /** How many messages a thread had when the agent was told that it was left. */
  readonly #told = new WeakMap<Thread, number>()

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
    delete thread.earlier
    return thread
  }

  /** Put a thread back on show, if it was put away. */
  bringBack(id: string): Thread | undefined {
    const thread = this.#threads.get(id)
    if (!thread || !isPutAway(thread)) return undefined
    delete thread.earlier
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

  /** The threads on show. */
  list(): Thread[] {
    return this.all().filter(thread => !isPutAway(thread))
  }

  all(): Thread[] {
    return [...this.#threads.values()]
  }

  /** Those that go with a folder's diff, put away or not. */
  in(dir: string): Thread[] {
    return this.all().filter(thread => thread.dir === dir)
  }

  /** The commits that threads were put away with, latest first. */
  earlier(): EarlierThreads[] {
    const commits = new Map<string, EarlierThreads>()
    for (const { id, earlier } of this.all().filter(isPutAway)) {
      const { hash, subject, at } = earlier!
      const commit = commits.get(hash) ?? { hash, subject, at, threads: [] }
      commit.threads.push(id)
      commits.set(hash, commit)
    }
    return [...commits.values()].sort((a, b) => b.at - a.at)
  }

  putAwayWith(hash: string): Thread[] {
    return this.all().filter(thread => isPutAway(thread) && thread.earlier?.hash === hash)
  }

  /** The threads that were put away unresolved, with the agent's word the last. Each is given once, unless there's more in it by then. */
  takeLeft(): Thread[] {
    const left = this.all().filter(thread => isPutAway(thread) && !thread.resolved && !isWaiting(thread) && this.#told.get(thread) !== thread.messages.length)
    for (const thread of left) this.#told.set(thread, thread.messages.length)
    return left
  }

  clear(): void {
    this.#threads.clear()
  }
}
