import { isDeepStrictEqual } from 'node:util'
import type { WorkingDiff } from './diff.js'
import { readHistory, Step, type Change } from './step.js'
import { isPutAway, isWaiting, type Commit, type Thread } from './threads.js'

/** A diff, and when it was taken, in ms. */
export interface TakenDiff extends WorkingDiff {
  at: number
}

/** Where threads belong with a new diff. */
export interface Placing {
  now: TakenDiff
  /** From the diff that threads were last placed by to this one. */
  step: Step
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
  #last: TakenDiff

  constructor(diff: TakenDiff) {
    this.#last = diff
  }

  /** The diff that threads were last placed by. */
  get last(): TakenDiff {
    return this.#last
  }

  /** Note that the diff was still the same at some later time. Returns false when threads are yet to be placed by it. */
  confirm(now: TakenDiff): boolean {
    if (now.diff !== this.#last.diff || now.from !== this.#last.from) return false
    this.#last = now
    return true
  }

  /** Decide where threads belong with a new diff. */
  async place(projectDir: string, threads: Thread[], now: TakenDiff): Promise<Placing> {
    const last = this.#last
    const states = threads.map(stateOf)
    const commits = threads.filter(isPutAway).flatMap(thread => [thread.earlier!.hash, this.#seen.get(thread)!.start!])
    const step = new Step(projectDir, last, now, await readHistory(projectDir, last, now, commits))
    const places = await Promise.all(threads.map(async (thread, i) => {
      const { file, seen } = this.#follow(thread, step)
      const decided = isPutAway(thread) ? await bringBack(step, thread, file, seen) : await putAway(step, thread, file, seen, last.at)
      return { thread, file, ...decided, was: states[i]! }
    }))
    // Another diff was kept meanwhile, as when the base is changed during a poll.
    return this.#last.diff === last.diff && this.#last.from === last.from ? { now, step, places } : this.place(projectDir, threads, now)
  }

  /** Put threads where they belong. Those begun since that was decided stay, and follow their files. Returns whether any moved. */
  keep({ now, step, places }: Placing, threads: Thread[]): boolean {
    this.#last = now
    const placed = new Set(places.map(({ thread }) => thread))
    const begun = threads.filter(thread => !placed.has(thread))
      .map(thread => ({ thread, ...this.#follow(thread, step), earlier: thread.earlier, was: stateOf(thread) }))
    let moved = false
    for (const { thread, file: followed, seen, was, ...place } of [...places, ...begun]) {
      // A line of another version of the file is read by the name it had there.
      const file = thread.commit || thread.keptAt ? thread.file : followed
      // One that the reviewer or the agent has touched since then stays where that put it.
      const earlier = isDeepStrictEqual(stateOf(thread), was) ? place.earlier : thread.earlier
      moved ||= file !== thread.file || earlier !== thread.earlier
      Object.assign(thread, { file, earlier })
      this.#seen.set(thread, seen)
    }
    return moved
  }

  /** A thread's file and the changes it's about, by the names they have after a step. A new thread was begun on the diff before it. */
  #follow(thread: Thread, step: Step): Pick<Place, 'file' | 'seen'> {
    const { file } = thread
    const { first, ...rest } = this.#seen.get(thread) ?? { first: step.changesBefore(file), last: step.changesBefore(file) }
    return { file: file === null ? null : step.follow(file), seen: { ...rest, first: step.rename(first), last: step.rename(rest.last) } }
  }
}

/** What may change about a thread while its place is being decided. */
function stateOf({ earlier, resolved, messages }: Thread): Place['was'] {
  return { earlier, resolved, messages: messages.length }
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
  const lost = step.lost.has(earlier.hash) && step.lost.has(seen.start!)
  const again = step.findAgain(earlier, file)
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
