import type { DiffResult } from './diff.js'

export interface DiffPoller {
  start: () => void
  stop: () => void
}

export interface DiffPollerOptions {
  intervalMs: number
  getProjectDir: () => string
  getBase: () => string | undefined
  getCurrentDiff: (projectDir: string, base?: string) => Promise<DiffResult>
  getLastDiff: () => DiffResult
  setLastDiff: (result: DiffResult) => void
  hasClients: () => boolean
  broadcast: (msg: Record<string, unknown>) => void
  log?: (msg: string) => void
}

export function createDiffPoller(opts: DiffPollerOptions): DiffPoller {
  let timer: ReturnType<typeof setTimeout> | null = null
  let running = false
  let stopped = true

  async function tick(): Promise<void> {
    if (stopped) return

    if (!opts.hasClients()) {
      schedule()
      return
    }

    if (running) {
      opts.log?.('marginalia: skipping diff poll because previous poll is still running\n')
      schedule()
      return
    }

    running = true
    try {
      const base = opts.getBase()
      const result = await opts.getCurrentDiff(opts.getProjectDir(), base)
      // A base change during the poll makes this diff stale.
      if (!stopped && base === opts.getBase()) {
        const last = opts.getLastDiff()
        // HEAD can move without changing the diff; keep `from` current anyway.
        if (result.diff !== last.diff || result.from !== last.from) opts.setLastDiff(result)
        if (result.diff !== last.diff) opts.broadcast({ type: 'diff', diff: result.diff, base: base ?? null })
      }
    } catch (err) {
      opts.log?.(`marginalia: diff poll failed: ${err instanceof Error ? err.message : err}\n`)
    } finally {
      running = false
      schedule()
    }
  }

  function schedule(): void {
    if (stopped) return
    timer = setTimeout(() => { void tick() }, opts.intervalMs)
  }

  return {
    start() {
      if (!stopped) return
      stopped = false
      schedule()
    },
    stop() {
      stopped = true
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    }
  }
}
