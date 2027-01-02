import type { DiffResult } from './diff.js'
import type { CodeChanges } from './drawings.js'

/** A diff, the branch checked out then, and the code in drawings that changed along with the diff. */
export type ReviewDiff = DiffResult & { branch?: string | null, code?: CodeChanges }

/** How the reviewer sees polling: its current pace, and the last poll's error if it failed. */
export interface PollStatus {
  everyMs: number
  error: string | null
}

export interface DiffPoller {
  start: () => void
  stop: () => void
  /** Poll now at the fastest pace, for a change the reviewer is waiting on. */
  kick: () => void
  /** Poll now, and wait for the diff to include every edit made before the call, or for `timeoutMs`. */
  refresh: (timeoutMs: number) => Promise<void>
}

export interface DiffPollerOptions {
  /** The fastest pace, and how often to look for a browser while none is connected. */
  intervalMs: number
  /** Slower paces, ascending; a diff waits for the first at least three times the duration of the last two, whichever was faster. */
  paceStepsMs?: number[]
  getProjectDir: () => string
  getBase: () => string | undefined
  getCurrentDiff: (projectDir: string, base?: string) => Promise<ReviewDiff>
  getLastDiff: () => DiffResult
  /** Whether a result has something to set though its diff is the last one. */
  hasMore?: (result: ReviewDiff) => boolean
  setLastDiff: (result: ReviewDiff) => void
  hasClients: () => boolean
  broadcast: (msg: Record<string, unknown>) => void
  log?: (msg: string) => void
  /** Called when the pace or the error changes. */
  onStatus?: (status: PollStatus) => void
  now?: () => number
}

// Waiting three times a diff's duration keeps git busy at most a quarter of the time, up to the last step.
const PACE_FACTOR = 3
// Steps rather than a continuous pace, so ordinary jitter doesn't change what the reviewer sees.
const PACE_STEPS_MS = [1000, 2000, 5000, 10_000, 30_000]

// Git errors can name the per-call temporary index; drop it so one failure reads the same every time.
function normaliseError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return (message.split('\n')[0] ?? '').replace(/[^\s'"`]*marginalia-[A-Za-z0-9]+[^\s'"`:]*/g, '<temporary index>')
}

export function createDiffPoller(opts: DiffPollerOptions): DiffPoller {
  const now = opts.now ?? Date.now
  const steps = opts.paceStepsMs ?? PACE_STEPS_MS
  let timer: ReturnType<typeof setTimeout> | null = null
  let running = false
  let kicked = false
  let stopped = true
  // Called when the next poll to start has finished.
  let waiting: (() => void)[] = []
  let everyMs = opts.intervalMs
  let lastElapsed = 0
  let status: PollStatus = { everyMs, error: null }

  function paceFor(elapsedMs: number): number {
    const target = elapsedMs * PACE_FACTOR
    if (target <= opts.intervalMs) return opts.intervalMs
    return steps.find(step => step >= target) ?? steps.at(-1) ?? opts.intervalMs
  }

  function report(next: PollStatus, elapsedMs: number): void {
    if (next.error && next.error !== status.error) opts.log?.(`marginalia: diff poll failed: ${next.error}\n`)
    if (next.everyMs !== status.everyMs) {
      opts.log?.(`marginalia: diff took ${(elapsedMs / 1000).toFixed(1)}s, polling every ${(next.everyMs / 1000).toFixed(1)}s\n`)
    }
    const changed = next.everyMs !== status.everyMs || next.error !== status.error
    status = next
    if (changed) opts.onStatus?.(status)
  }

  async function tick(): Promise<void> {
    timer = null
    if (stopped || running) return
    const served = waiting
    waiting = []

    // Looking for a browser costs nothing, so a newly opened page waits only the fastest pace.
    if (!opts.hasClients()) {
      for (const resolve of served) resolve()
      schedule(opts.intervalMs)
      return
    }

    running = true
    kicked = false
    const base = opts.getBase()
    const startedAt = now()
    let error: string | null = null
    try {
      const result = await opts.getCurrentDiff(opts.getProjectDir(), base)
      if (!stopped && base === opts.getBase()) {
        const last = opts.getLastDiff()
        // HEAD can move without changing the diff, only where it starts.
        if (result.diff !== last.diff || result.from !== last.from || opts.hasMore?.(result)) {
          opts.setLastDiff(result)
          opts.broadcast({ type: 'diff', ...result, base: base ?? null })
        }
      }
    } catch (err) {
      error = normaliseError(err)
    } finally {
      running = false
      const elapsed = now() - startedAt
      // A base change during the poll makes its result, error and timing stale.
      if (!stopped && base === opts.getBase()) {
        // One slow diff may only mean that the computer was busy, and would leave the page far behind.
        const typical = Math.min(elapsed, lastElapsed)
        lastElapsed = elapsed
        everyMs = paceFor(typical)
        report({ everyMs, error }, typical)
      }
      schedule(kicked ? 0 : everyMs)
      for (const resolve of served) resolve()
    }
  }

  function schedule(delayMs: number): void {
    if (stopped) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => { void tick() }, delayMs)
  }

  function kick(): void {
    if (stopped) return
    everyMs = opts.intervalMs
    if (running) kicked = true
    else schedule(0)
  }

  return {
    start() {
      if (!stopped) return
      stopped = false
      schedule(opts.intervalMs)
    },
    stop() {
      stopped = true
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      for (const resolve of waiting.splice(0)) resolve()
    },
    kick,
    refresh(timeoutMs) {
      if (stopped) return Promise.resolve()
      return new Promise(resolve => {
        const timer = setTimeout(resolve, timeoutMs)
        waiting.push(() => {
          clearTimeout(timer)
          resolve()
        })
        kick()
      })
    }
  }
}
