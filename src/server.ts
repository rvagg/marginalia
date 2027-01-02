#!/usr/bin/env node

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { randomBytes } from 'node:crypto'
import { readFileSync, writeSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createMcpServer } from './mcp.js'
import { createHttpServer } from './http.js'
import { currentBranch, getCurrentDiff, repositoryRoot } from './diff.js'
import { settleBase } from './refs.js'
import type { FirstDiff } from './live-diff.js'
import { Review } from './review.js'
import { findReviewer } from './reviewer.js'
import { describeSession, fromSession } from './session.js'
import { cleanUp } from './commands.js'
import { closeWithin, takeTurns, watchParentDisconnect } from './lifecycle.js'
import { browserUrls, isValidToken, loopbackUrl } from './access.js'
import { describeIdle, type IdleHistory } from './idle.js'
import { formatDuration, parseDuration, watchIdle, type IdleWatch } from './idle-stop.js'
import { isStillThere, watchWorktrees } from './worktrees.js'

const ROOT_DIR = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const { version } = JSON.parse(readFileSync(join(ROOT_DIR, 'package.json'), 'utf-8'))
const UI_DIR = join(ROOT_DIR, 'ui')

const DEFAULT_PORT = parseInt(process.env.MARGINALIA_PORT ?? '0', 10)
const DEFAULT_HOST = process.env.MARGINALIA_HOST ?? '127.0.0.1'
const AUTO_START = process.env.MARGINALIA_AUTO_START === '1'
const FIXED_TOKEN = process.env.MARGINALIA_TOKEN || undefined
const IDLE_STOP = process.env.MARGINALIA_IDLE_STOP || undefined

const session = describeSession()

const review = new Review({
  session: session.claude.sessionId,
  noteActivity: () => { idleWatch?.touch() }
})

// Tells the agent why there's no review, so it can explain rather than guess.
const idle: IdleHistory = { processStartedAt: Date.now() }

let serverUrl = ''
let localUrl: string | undefined
let closeHttp: (() => Promise<void>) | null = null
let idleWatch: IdleWatch | null = null
let stopWatchingWorktrees = () => {}
// A start takes a while, and another start or a stop in the middle of it would lose track of a server.
const inTurn = takeTurns()

// Lifecycle

const MAX_PORT_ATTEMPTS = 10
// How long a page has to say goodbye, or a request to finish, when the review stops.
const CLOSE_GRACE_MS = 1000
const EXIT_LIMIT_MS = 5000

function tryListen(port: number, host: string, attempt: number): Promise<{ close: () => Promise<void>; host: string; port: number }> {
  return new Promise((resolve, reject) => {
    const server = createHttpServer(UI_DIR, review, mcp, { publishComment, openWorktree })
    const close = closeWithin(server, CLOSE_GRACE_MS)

    function onError(err: NodeJS.ErrnoException) {
      server.close()
      if (err.code === 'EADDRINUSE' && attempt < MAX_PORT_ATTEMPTS) {
        process.stderr.write(`marginalia: port ${port} in use, trying ${port + 1}\n`)
        tryListen(port + 1, host, attempt + 1).then(resolve, reject)
      } else {
        reject(new Error(`could not bind to port ${port}: ${err.message}`))
      }
    }

    server.once('error', onError)

    server.listen(port, host, () => {
      server.removeListener('error', onError)
      const addr = server.address()
      const boundPort = typeof addr === 'object' && addr ? addr.port : port
      const boundHost = typeof addr === 'object' && addr ? addr.address : host
      resolve({ close, host: boundHost, port: boundPort })
    })
  })
}

type StartOptions = { dir?: string; base?: string; port?: number; host?: string; title?: string }

/**
 * Start a review, or add a folder to the one that's running, and say so for the
 * agent. If the signal is aborted before its turn it does nothing. After that it
 * carries on, so an agent whose client gave up on a slow repository can still
 * ask for its URL.
 */
export function startServer(opts: StartOptions = {}, signal?: AbortSignal): Promise<string> {
  return inTurn(async () => {
    try {
      const report = await openFolder(opts)
      delete idle.failedStart
      return report
    } catch (err) {
      idle.failedStart = { error: err instanceof Error ? err.message : String(err), at: Date.now() }
      throw err
    }
  }, signal)
}

async function openFolder(opts: StartOptions): Promise<string> {
  const dir = fromSession(session, opts.dir)
  const projectDir = await repositoryRoot(dir)
  if (!closeHttp) return startReview(dir, projectDir, opts)
  // Only a stop clears a review, so that it's never by mistake.
  if (review.diffs.has(projectDir)) return describeOpen(projectDir, opts.title)
  if (opts.port !== undefined || opts.host !== undefined) {
    throw new Error(`a folder is added to the review that's running, so leave out port and host. It's at ${serverUrl}`)
  }
  const slow = await addFolder(dir, projectDir, { base: opts.base })
  if (opts.title !== undefined) review.setTitle(opts.title)
  return `added ${projectDir} to the review, in a tab of its own, at ${serverUrl}${slow}`
}

/**
 * Add a worktree that the reviewer picked on the page, unless the review is over
 * by then. It has to be one the page was offered, so that it can't look anywhere
 * else on the machine.
 */
function openWorktree(dir: string): Promise<void> {
  const { instance } = review
  return inTurn(async () => {
    if (!closeHttp || review.instance !== instance) return
    const offered = review.worktrees.find(worktree => worktree.dir === dir)
    if (!offered || !await isStillThere(offered)) throw new Error('the worktree has gone')
    if (review.diffs.has(dir)) throw new Error(`${dir} is already open`)
    await addFolder(dir, dir, { byUser: true })
  })
}

async function addFolder(dir: string, projectDir: string, { base, byUser }: { base?: string, byUser?: boolean }): Promise<string> {
  const { first, slow } = await takeFirstDiff(dir, projectDir, base)
  review.add({ ...first, byUser }).follow()
  // It may have taken longer than the review can be idle.
  idleWatch?.touch()
  return slow
}

async function startReview(dir: string, projectDir: string, opts: StartOptions): Promise<string> {
  if (FIXED_TOKEN !== undefined && !isValidToken(FIXED_TOKEN)) {
    throw new Error('MARGINALIA_TOKEN must be at least 16 characters of A-Z, a-z, 0-9, _ or -')
  }
  const idleStopMs = IDLE_STOP === undefined ? undefined : parseDuration(IDLE_STOP)
  if (IDLE_STOP !== undefined && idleStopMs === undefined) {
    throw new Error('MARGINALIA_IDLE_STOP must be a whole number and a unit, such as 30m, 12h or 2d')
  }

  const reviewer = findReviewer(dir)
  const { first, slow } = await takeFirstDiff(dir, projectDir, opts.base)
  const diff = review.open({
    ...first, title: opts.title,
    reviewer: await reviewer,
    token: FIXED_TOKEN ?? randomBytes(18).toString('base64url')
  })

  const result = await tryListen(opts.port ?? DEFAULT_PORT, opts.host ?? DEFAULT_HOST, 1)
  closeHttp = result.close
  serverUrl = browserUrls(result.host, result.port, review.token, networkInterfaces())
  localUrl = loopbackUrl(result.host, result.port)

  diff.follow()
  stopWatchingWorktrees = watchWorktrees(review)
  if (idleStopMs !== undefined) idleWatch = watchIdle(idleStopMs, () => stopIdle(idleStopMs), { inTurn })

  // The token stays out of the client's logs.
  process.stderr.write(`marginalia: listening on ${result.host}:${result.port}\n`)
  return `marginalia started at ${serverUrl}${slow}`
}

/** Takes the first diff of a folder. `slow` tells the agent if that took long, as it explains a slow start and slower live updates. */
async function takeFirstDiff(dir: string, projectDir: string, asked = session.base): Promise<{ first: FirstDiff, slow: string }> {
  const base = asked && await settleBase(dir, asked)
  const startedAt = Date.now()
  const [taken, branch] = await Promise.all([getCurrentDiff(dir, base), currentBranch(dir)])
  const seconds = (Date.now() - startedAt) / 1000
  process.stderr.write(`marginalia: watching ${projectDir}${base ? ` against ${base}` : ''}, first diff took ${seconds.toFixed(1)}s\n`)
  return {
    first: { ...taken, projectDir, base, branch },
    slow: seconds >= 2 ? `\n(the diff took ${seconds.toFixed(1)}s; live updates will be paced to match)` : ''
  }
}

/** Why a start did nothing, and what the agent can do about it. */
function describeOpen(projectDir: string, title: string | undefined): string {
  return `${projectDir} is already open, at ${serverUrl}\n\n${review.diffs.get(projectDir)!.describe()}\n\n` +
    "Nothing was changed. The user can pick another base above the diff on the page, and keep their threads. To begin afresh, call stop and then start: that clears every thread and drawing, and closes every folder." +
    (title !== undefined && title !== review.title ? ` To change the title, call set_title.` : '')
}

// The page hears why before its connection closes; the agent hears it from its next tool call.
async function stopIdle(afterMs: number): Promise<void> {
  const why = `after ${formatDuration(afterMs)} without activity`
  process.stderr.write(`marginalia: stopping the review of ${review.folders} ${why}\n`)
  await closeReview(why)
}

/** Stop the review, unless the signal is aborted before its turn, and say whether there was one. */
export function stopServer(signal?: AbortSignal): Promise<boolean> {
  return inTurn(async () => {
    const running = closeHttp !== null
    await closeReview()
    return running
  }, signal)
}

async function closeReview(why?: string): Promise<void> {
  idleWatch?.cancel()
  idleWatch = null
  stopWatchingWorktrees()
  if (closeHttp) {
    // Tools see the review as stopped from here, not once the last connection has closed.
    const close = closeHttp
    closeHttp = null
    idle.stopped = { dir: review.folders, at: Date.now(), ...(why && { why }) }
    review.close(why)
    await close()
  }
  serverUrl = ''
  localUrl = undefined
}

// MCP channel server

const { server: mcp, publishComment, checkDelivery } = createMcpServer({
  session,
  review,
  version,
  getUrl: () => serverUrl,
  getLocalUrl: () => localUrl,
  startServer,
  stopServer,
  isRunning: () => closeHttp !== null,
  notRunning: () => describeIdle(idle, Date.now())
})

// Start

// Every exit the process can observe says why in the client's log, so a
// vanished server can be explained. Writes are synchronous: on macOS a pipe
// write is asynchronous and would be lost to the exit that follows.
let exitLogged = false
function logExit(reason: string): void {
  if (exitLogged) return
  exitLogged = true
  try { writeSync(2, `marginalia: exiting: ${reason}\n`) } catch {}
}

function exitOnParentDisconnect(): void {
  watchParentDisconnect(process.stdin, process.stdout, process.stderr, (reason) => {
    logExit(reason)
    // Out of turn, as a start can take minutes.
    void Promise.race([closeReview(), delay(EXIT_LIMIT_MS)]).finally(() => process.exit(0))
  })
  // Logged, then re-raised: the handler is gone, so the default disposition kills the process as before.
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.once(signal, () => {
      logExit(signal)
      cleanUp()
      process.kill(process.pid, signal)
    })
  }
  process.on('exit', (code) => {
    logExit(`code ${code}`)
    cleanUp()
  })
}

async function main(): Promise<void> {
  exitOnParentDisconnect()
  await mcp.connect(new StdioServerTransport())

  if (AUTO_START) {
    try {
      await startServer()
      if (mcp.getClientVersion()) await checkDelivery()
    } catch (err) {
      process.stderr.write(`marginalia: auto-start failed: ${err instanceof Error ? err.message : err}\n`)
      // Don't exit — keep MCP server alive so the user can retry with start tool
    }
  }
}

process.on('unhandledRejection', (err) => {
  process.stderr.write(`marginalia: unhandled rejection: ${err instanceof Error ? err.stack : err}\n`)
})

process.on('uncaughtException', (err) => {
  process.stderr.write(`marginalia: uncaught exception: ${err.stack}\n`)
})

main().catch((err) => {
  process.stderr.write(`marginalia: fatal: ${err}\n`)
  process.exit(1)
})
