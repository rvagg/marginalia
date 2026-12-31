import type { DiffResult } from './diff.js'
import { readHistory, Step, type Change } from './step.js'
import { isPutAway, isWaiting, type Commit, type Thread } from './threads.js'

/** A diff, and when it was taken, in ms. */
export interface TakenDiff extends DiffResult {
  at: number
}

/** Where threads belong with a new diff. */
export interface Placing {
  now: TakenDiff
  places: Place[]
}

interface Place {
  thread: Thread
  /** Its file, by the name it has now. */
  file: string | null
  earlier: Thread['earlier']
  seen: Seen
  /** The thread as it was before this was decided. */
  was: { earlier: Thread['earlier'], resolved: boolean, messages: number }
}

/** The changes a thread is about: all in its file, or in the whole diff if it has none. */
interface Seen {
  /** As they were when it began, and in the last diff to have any. */
  first: Change[]
  last: Change[]
  /** Where the diff started when the thread was put away. */
  start?: string
}

/**
 * Puts threads away when what they're about is committed, and brings them back
 * when that's undone.
 *
 * The diff decides: a thread goes only once none of its changes are in the
 * diff, and is back when any return. So how the commits came about doesn't
 * matter, and the one that a thread is listed under is only a heading.
 */
export class Shelf {
  readonly #seen = new WeakMap<Thread, Seen>()
  /** The diff that threads were last placed by. */
  #last: TakenDiff

  constructor(diff: TakenDiff) {
    this.#last = diff
  }

  /** Note that the diff was still the same at some later time. */
  confirm({ diff, from, at }: TakenDiff): void {
    if (diff === this.#last.diff && from === this.#last.from) this.#last = { diff, from, at }
  }

  /** Decide where threads belong with a new diff. */
  async place(projectDir: string, threads: Thread[], now: TakenDiff): Promise<Placing> {
    const last = this.#last
    if (!threads.length) return { now, places: [] }
    const states = threads.map(({ earlier, resolved, messages }) => ({ earlier, resolved, messages: messages.length }))
    const starts = threads.filter(isPutAway).flatMap(thread => this.#seen.get(thread)?.start ?? [])
    const step = new Step(projectDir, last, now, await readHistory(projectDir, last.from, now.from, starts))
    const places = await Promise.all(threads.map(async (thread, i) => {
      const { file: sent, commit, keptAt } = thread
      const file = sent === null ? null : step.follow(sent)
      const { first, ...rest } = this.#seen.get(thread) ?? { first: step.changesBefore(sent), last: step.changesBefore(sent) }
      const seen = { ...rest, first: step.rename(first), last: step.rename(rest.last) }
      const decided = isPutAway(thread) ? await bringBack(step, thread, file, seen) : await putAway(step, thread, file, seen, last.at)
      // A line of another version of the file is read by the name it had there.
      return { thread, file: commit || keptAt ? sent : file, ...decided, was: states[i]! }
    }))
    // Another diff was kept meanwhile, as when the base is changed during a poll.
    return this.#last.diff === last.diff && this.#last.from === last.from ? { now, places } : this.place(projectDir, threads, now)
  }

  /** Put threads where they belong. Returns whether any moved. */
  keep({ now, places }: Placing): boolean {
    this.#last = now
    let moved = false
    for (const { thread, file, seen, was, ...place } of places) {
      // One that the reviewer or the agent has touched since then stays where that put it, but its file may have a new name.
      const touched = thread.earlier !== was.earlier || thread.resolved !== was.resolved || thread.messages.length !== was.messages
      const earlier = touched ? thread.earlier : place.earlier
      moved ||= file !== thread.file || earlier !== thread.earlier
      Object.assign(thread, { file, earlier })
      this.#seen.set(thread, seen)
    }
    return moved
  }
}

type Decided = Pick<Place, 'earlier' | 'seen'>

/**
 * Whether a thread on show stays. One on changed lines goes once the commit
 * that the diff starts from has them. Any other goes when its file has left the
 * diff, or nothing is left in it, and something was committed. An answer given
 * since the last diff stays, as the reviewer may not have read it.
 */
async function putAway(step: Step, thread: Thread, file: string | null, seen: Seen, since: number): Promise<Decided> {
  const { earlier, messages } = thread
  const changes = step.changesNow(file)
  const stay = { earlier, seen: earlier?.back || !changes.length ? seen : { ...seen, last: changes } }
  if (!step.added.length || isWaiting(thread) || messages.at(-1)!.at >= since) return stay

  // The diff starts again where it did when this was put away.
  const same = step.added.find(({ hash }) => hash === earlier?.hash)
  if (!same && (changes.length || !step.tookFile) && !await step.isCommitted(thread, seen.last)) return stay
  if (await step.isPending(thread, [...seen.first, ...seen.last])) return stay
  return { earlier: nameOf(same ?? step.newest(file)!), seen: { ...seen, start: step.start } }
}

/** Whether a thread that was put away is back, and if not, which commit it's under now. */
async function bringBack(step: Step, thread: Thread, file: string | null, seen: Seen): Promise<Decided> {
  const earlier = thread.earlier!
  const back = { earlier: { ...earlier, back: true as const }, seen }
  if (await step.isPending(thread, [...seen.first, ...seen.last])) return back
  const lost = step.lost.has(seen.start!)
  const again = step.findAgain(earlier, lost)
  if (!lost && !again) return { earlier, seen }
  const committed = await step.isCommitted(thread, seen.last)
  // Its commit was undone, but its line was edited since: it's outdated, and back with its file.
  if (!again && !committed && file !== null && step.changesNow(file).length) return back
  const under = again ?? (committed ? step.newest(file) : undefined)
  return { earlier: under ? nameOf(under) : earlier, seen: { ...seen, start: step.start } }
}

function nameOf({ hash, subject, at }: Commit): Commit {
  return { hash, subject, at }
}
