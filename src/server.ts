#!/usr/bin/env node

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { randomBytes } from 'node:crypto'
import { readFileSync, writeSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import type { WebSocket } from 'ws'
import { createMcpServer } from './mcp.js'
import { broadcast as sendToTabs, createHttpServer } from './http.js'
import { getCurrentDiff, repositoryRoot } from './diff.js'
import { createDiffPoller, type DiffPoller, type ReviewDiff } from './poller.js'
import { settleBase } from './refs.js'
import { findReviewer } from './reviewer.js'
import type { WebState } from './http.js'
import { watchPickup } from './pickup.js'
import { CommentMailbox } from './comments.js'
import { DrawingBoard } from './drawings.js'
import { ThreadLog } from './threads.js'
import { cleanUp } from './commands.js'
import { closeWithin, watchParentDisconnect } from './lifecycle.js'
import { browserUrls, isValidToken, loopbackUrl } from './access.js'
import { describeIdle, type IdleHistory } from './idle.js'
import { formatDuration, parseDuration, watchIdle, type IdleWatch } from './idle-stop.js'

const ROOT_DIR = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const { version } = JSON.parse(readFileSync(join(ROOT_DIR, 'package.json'), 'utf-8'))
const UI_DIR = join(ROOT_DIR, 'ui')

const DEFAULT_PORT = parseInt(process.env.MARGINALIA_PORT ?? '0', 10)
const DEFAULT_HOST = process.env.MARGINALIA_HOST ?? '127.0.0.1'
const DEFAULT_BASE = process.env.MARGINALIA_BASE || undefined
const AUTO_START = process.env.MARGINALIA_AUTO_START === '1'
const FIXED_TOKEN = process.env.MARGINALIA_TOKEN || undefined
const IDLE_STOP = process.env.MARGINALIA_IDLE_STOP || undefined

// Shared state

const state: WebState = {
  clients: new Set<WebSocket>(),
  lastDiff: '',
  diffFrom: '',
  projectDir: process.cwd(),
  mailbox: new CommentMailbox(),
  pickup: { ask: false, unseen: [] },
  threads: new ThreadLog(),
  drawings: new DrawingBoard(),
  token: '',
  poll: { everyMs: 0, error: null },
  instance: '',
  title: '',
  // Claude Code names its session to the servers it starts.
  session: process.env.CLAUDE_CODE_SESSION_ID || null,
  reviewer: null,
  noteActivity: () => { idleWatch?.touch() },
  received: new Set()
}

// Tells the agent why there's no review, so it can explain rather than guess.
const idle: IdleHistory = { processStartedAt: Date.now() }

let serverUrl = ''
let localUrl: string | undefined
let closeHttp: (() => Promise<void>) | null = null
let poller: DiffPoller | null = null
let idleWatch: IdleWatch | null = null

function broadcast(msg: Record<string, unknown>): void {
  sendToTabs(state, msg)
}

const pickupWatch = watchPickup(state.mailbox, pickup => {
  state.pickup = pickup
  broadcast({ type: 'pickup', ...pickup })
})

// Lifecycle

const MAX_PORT_ATTEMPTS = 10
// How long a page has to say goodbye, or a request to finish, when the review stops.
const CLOSE_GRACE_MS = 1000
const EXIT_LIMIT_MS = 5000
// How long an agent's tab waits for the diff to catch up. Most take well under a second.
const DIFF_REFRESH_MS = 2000

function tryListen(port: number, host: string, attempt: number): Promise<{ close: () => Promise<void>; host: string; port: number }> {
  return new Promise((resolve, reject) => {
    const server = createHttpServer(UI_DIR, state, mcp, publishComment, setBase)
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

export async function startServer(opts: StartOptions = {}): Promise<string> {
  try {
    const url = await startReview(opts)
    delete idle.failedStart
    return url
  } catch (err) {
    idle.failedStart = { error: err instanceof Error ? err.message : String(err), at: Date.now() }
    throw err
  }
}

async function startReview(opts: StartOptions): Promise<string> {
  if (FIXED_TOKEN !== undefined && !isValidToken(FIXED_TOKEN)) {
    throw new Error('MARGINALIA_TOKEN must be at least 16 characters of A-Z, a-z, 0-9, _ or -')
  }
  const idleStopMs = IDLE_STOP === undefined ? undefined : parseDuration(IDLE_STOP)
  if (IDLE_STOP !== undefined && idleStopMs === undefined) {
    throw new Error('MARGINALIA_IDLE_STOP must be a whole number and a unit, such as 30m, 12h or 2d')
  }

  const dir = opts.dir ?? process.cwd()
  const port = opts.port ?? DEFAULT_PORT
  const host = opts.host ?? DEFAULT_HOST
  const asked = opts.base ?? DEFAULT_BASE
  const base = asked && await settleBase(dir, asked)

  // A running review stays up until the new one's diff succeeds.
  const diffStartedAt = Date.now()
  const reviewer = findReviewer(dir)
  const { diff, from } = await getCurrentDiff(dir, base)
  const diffSeconds = (Date.now() - diffStartedAt) / 1000
  const projectDir = await repositoryRoot(dir)
  state.reviewer = await reviewer
  if (closeHttp) {
    await stopServer()
  }
  state.mailbox.clear()
  state.threads.clear()
  state.drawings.clear()
  state.received.clear()
  state.instance = randomBytes(9).toString('base64url')
  if (opts.title !== undefined) state.title = opts.title
  state.projectDir = projectDir
  state.base = base
  state.lastDiff = diff
  state.diffFrom = from
  state.token = FIXED_TOKEN ?? randomBytes(18).toString('base64url')

  const result = await tryListen(port, host, 1)
  closeHttp = result.close
  serverUrl = browserUrls(result.host, result.port, state.token, networkInterfaces())
  localUrl = loopbackUrl(result.host, result.port)

  poller = createDiffPoller({
    intervalMs: 500,
    getProjectDir: () => state.projectDir,
    getBase: () => state.base,
    getCurrentDiff: takeDiff,
    getLastDiff: () => ({ diff: state.lastDiff, from: state.diffFrom }),
    setLastDiff: (result) => {
      keepDiff(result)
      state.noteActivity()
    },
    hasClients: () => state.clients.size > 0,
    broadcast,
    log: (msg) => { process.stderr.write(msg) },
    onStatus: (status) => {
      state.poll = status
      broadcast({ type: 'poll', ...status })
    }
  })
  state.poll = { everyMs: 500, error: null }
  poller.start()
  if (idleStopMs !== undefined) idleWatch = watchIdle(idleStopMs, () => { void stopIdle(idleStopMs) })

  // The token stays out of the client's logs.
  process.stderr.write(`marginalia: listening on ${result.host}:${result.port}\n`)
  process.stderr.write(`marginalia: watching ${projectDir}${base ? ` against ${base}` : ''}, first diff took ${diffSeconds.toFixed(1)}s\n`)

  // A slow repository explains a slow start, and slower live updates.
  return diffSeconds >= 2 ? `${serverUrl}\n(the diff took ${diffSeconds.toFixed(1)}s; live updates will be paced to match)` : serverUrl
}

// Drawings show code from the diff's files, so the page needs both from the same moment.
async function takeDiff(dir: string, base?: string): Promise<ReviewDiff> {
  const result = await getCurrentDiff(dir, base)
  if (result.diff === state.lastDiff) return result
  return { ...result, code: await state.drawings.follow(dir) }
}

function keepDiff({ diff, from, code = {} }: ReviewDiff): void {
  state.lastDiff = diff
  state.diffFrom = from
  state.drawings.update(code)
}

let baseRequest = 0

// The latest request wins; an earlier one that finishes later is dropped.
async function setBase(base: string | undefined): Promise<void> {
  const request = ++baseRequest
  const result = await takeDiff(state.projectDir, base)
  if (request !== baseRequest) return
  state.base = base
  keepDiff(result)
  broadcast({ type: 'diff', ...result, base: base ?? null })
  // Refresh the poll status, which may report the old base's failure.
  poller?.kick()
}

// The title belongs to the session, so it outlasts a stop and a restart.
function setTitle(title: string): void {
  state.title = title
  broadcast({ type: 'title', title })
}

// The page hears why before its connection closes; the agent hears it from its next tool call.
async function stopIdle(afterMs: number): Promise<void> {
  const why = `after ${formatDuration(afterMs)} without activity`
  process.stderr.write(`marginalia: stopping the review of ${state.projectDir} ${why}\n`)
  broadcast({ type: 'stopped', why })
  await stopServer(why)
}

export async function stopServer(why?: string): Promise<void> {
  idleWatch?.cancel()
  idleWatch = null
  if (poller) {
    poller.stop()
    poller = null
  }
  if (closeHttp) {
    // Tools see the review as stopped from here, not once the last connection has closed.
    const close = closeHttp
    closeHttp = null
    idle.stopped = { dir: state.projectDir, at: Date.now(), ...(why && { why }) }
    for (const ws of state.clients) {
      // A submission still arriving would reach the agent unacknowledged; the page keeps it as unsent.
      ws.removeAllListeners('message')
      ws.close()
    }
    state.clients.clear()
    state.mailbox.endWaits(`The review of ${state.projectDir} has stopped${why ? ' ' + why : ''}. Don't run this command again.`)
    await close()
  }
  serverUrl = ''
  localUrl = undefined
  state.lastDiff = ''
  state.diffFrom = ''
}

// MCP channel server


const { server: mcp, publishComment, checkDelivery } = createMcpServer({
  broadcast,
  getUrl: () => serverUrl,
  getLocalUrl: () => localUrl,
  getProjectDir: () => state.projectDir,
  refreshDiff: async () => {
    await poller?.refresh(DIFF_REFRESH_MS)
    return { diff: state.lastDiff, from: state.diffFrom }
  },
  describeDiff: () => `The diff compares the files in ${state.projectDir}, new ones included, with commit ${state.diffFrom.slice(0, 12)}, ${state.base ? `the merge-base of HEAD and ${state.base}` : 'the last commit'}.`,
  mailbox: state.mailbox,
  setAsk: pickupWatch.setAsk,
  threads: state.threads,
  drawings: state.drawings,
  hasPage: () => state.clients.size > 0,
  version,
  startServer,
  stopServer,
  setTitle,
  noteActivity: state.noteActivity,
  notRunning: () => describeIdle(idle, Date.now()),
  isRunning: () => closeHttp !== null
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
    void Promise.race([stopServer(), delay(EXIT_LIMIT_MS)]).finally(() => process.exit(0))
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
