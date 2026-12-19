/** What happened to the last review, for explaining why none is running. */
export interface IdleHistory {
  processStartedAt: number
  /** why is set when marginalia stopped the review itself, such as "after 12 hours without activity". */
  stopped?: { dir: string, at: number, why?: string }
  failedStart?: { error: string, at: number }
}

function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 90) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours} hours ago`
  return `${Math.round(hours / 24)} days ago`
}

/** Why no review is running, worded for an agent to relay. */
export function describeIdle(history: IdleHistory, now: number): string {
  const events: string[] = []
  if (history.failedStart) events.push(`the last start failed ${ago(now - history.failedStart.at)}: ${history.failedStart.error}`)
  if (history.stopped) events.push(`the review of ${history.stopped.dir} stopped ${ago(now - history.stopped.at)}${history.stopped.why ? ' ' + history.stopped.why : ''}`)
  if (events.length > 0) return `marginalia is not running: ${events.join('; ')}. Call start to begin a review.`
  return `marginalia is not running. This server process started ${ago(now - history.processStartedAt)} and hasn't run a review; ` +
    'if one was running before then, the client restarted the server. Call start to begin one.'
}
