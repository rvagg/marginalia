const UNITS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const
const NAMES = { s: 'second', m: 'minute', h: 'hour', d: 'day' } as const
// Node's timers fire at once beyond this; a longer wait is made of several.
const MAX_TIMER_MS = 2 ** 31 - 1

/** Parses a positive whole duration such as 90s, 30m, 12h or 2d; undefined if it isn't one. */
export function parseDuration(value: string): number | undefined {
  const match = /^([1-9]\d*)([smhd])$/.exec(value.trim())
  return match ? Number(match[1]) * UNITS[match[2] as keyof typeof UNITS] : undefined
}

/** Words for a duration, in the largest unit that divides it: "12 hours". */
export function formatDuration(ms: number): string {
  for (const unit of ['d', 'h', 'm', 's'] as const) {
    const count = ms / UNITS[unit]
    if (Number.isInteger(count) && count >= 1) return `${count} ${NAMES[unit]}${count === 1 ? '' : 's'}`
  }
  return `${ms}ms`
}

export interface Clock {
  now: () => number
  setTimeout: (fn: () => void, ms: number) => unknown
  clearTimeout: (timer: unknown) => void
}

const systemClock: Clock = {
  now: Date.now,
  // Waiting to stop a review mustn't keep the process alive.
  setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
  clearTimeout: timer => clearTimeout(timer as NodeJS.Timeout)
}

export interface IdleWatch {
  /** Restarts the wait. */
  touch: () => void
  cancel: () => void
}

interface IdleOptions {
  clock?: Clock
  /** Runs a task once those ahead of it are done. */
  inTurn?: (task: () => Promise<void>) => Promise<void>
}

/** Calls onIdle once, after afterMs with no touch. Whatever goes ahead of it in turn can still cancel it, or be activity. */
export function watchIdle(afterMs: number, onIdle: () => void | Promise<void>, { clock = systemClock, inTurn = task => task() }: IdleOptions = {}): IdleWatch {
  let last = clock.now()
  let timer: unknown
  let cancelled = false
  // A touch only moves the deadline; the timer finds it when it fires.
  const arm = (ms: number) => { timer = clock.setTimeout(() => { void inTurn(check) }, Math.min(ms, MAX_TIMER_MS)) }
  const check = async () => {
    if (cancelled) return
    const quiet = clock.now() - last
    if (quiet >= afterMs) await onIdle()
    else arm(afterMs - quiet)
  }
  arm(afterMs)
  return {
    touch: () => { last = clock.now() },
    cancel: () => {
      cancelled = true
      clock.clearTimeout(timer)
    }
  }
}
