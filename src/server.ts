#!/usr/bin/env node

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import type { Server as HttpServer } from 'node:http'
import type { WebSocket } from 'ws'
import { createMcpServer } from './mcp.js'
import { createHttpServer } from './http.js'
import { getCurrentDiff } from './diff.js'
import { createDiffPoller, type DiffPoller } from './poller.js'
import type { WebState } from './http.js'
import { CommentMailbox } from './comments.js'
import { ThreadLog } from './threads.js'
import { watchParentDisconnect } from './lifecycle.js'
import { browserUrls, isValidToken } from './access.js'

const ROOT_DIR = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const { version } = JSON.parse(readFileSync(join(ROOT_DIR, 'package.json'), 'utf-8'))
const UI_DIR = join(ROOT_DIR, 'ui')

const DEFAULT_PORT = parseInt(process.env.MARGINALIA_PORT ?? '0', 10)
const DEFAULT_HOST = process.env.MARGINALIA_HOST ?? '127.0.0.1'
const DEFAULT_BASE = process.env.MARGINALIA_BASE || undefined
const AUTO_START = process.env.MARGINALIA_AUTO_START === '1'
const FIXED_TOKEN = process.env.MARGINALIA_TOKEN || undefined

// Shared state

const state: WebState = {
  clients: new Set<WebSocket>(),
  lastDiff: '',
  diffFrom: '',
  projectDir: process.cwd(),
  seq: 0,
  mailbox: new CommentMailbox(),
  threads: new ThreadLog(),
  token: ''
}

let serverUrl = ''
let httpServer: HttpServer | null = null
let poller: DiffPoller | null = null

function broadcast(msg: Record<string, unknown>): void {
  const data = JSON.stringify(msg)
  for (const ws of state.clients) {
    if (ws.readyState === ws.OPEN) ws.send(data)
  }
}

// Lifecycle

const MAX_PORT_ATTEMPTS = 10

function tryListen(port: number, host: string, attempt: number): Promise<{ server: HttpServer; host: string; port: number }> {
  return new Promise((resolve, reject) => {
    const server = createHttpServer(UI_DIR, state, mcp, publishComment, setBase)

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
      resolve({ server, host: boundHost, port: boundPort })
    })
  })
}

export async function startServer(opts: { dir?: string; base?: string; port?: number; host?: string } = {}): Promise<string> {
  if (FIXED_TOKEN !== undefined && !isValidToken(FIXED_TOKEN)) {
    throw new Error('MARGINALIA_TOKEN must be at least 16 characters of A-Z, a-z, 0-9, _ or -')
  }

  if (httpServer) {
    await stopServer()
  }

  const dir = opts.dir ?? process.cwd()
  const port = opts.port ?? DEFAULT_PORT
  const host = opts.host ?? DEFAULT_HOST
  const base = opts.base ?? DEFAULT_BASE

  const { diff, from } = await getCurrentDiff(dir, base)
  state.mailbox.clear()
  state.threads.clear()
  state.projectDir = dir
  state.base = base
  state.lastDiff = diff
  state.diffFrom = from
  state.token = FIXED_TOKEN ?? randomBytes(18).toString('base64url')

  const result = await tryListen(port, host, 1)
  httpServer = result.server
  serverUrl = browserUrls(result.host, result.port, state.token, networkInterfaces())

  poller = createDiffPoller({
    intervalMs: 500,
    getProjectDir: () => state.projectDir,
    getBase: () => state.base,
    getCurrentDiff,
    getLastDiff: () => ({ diff: state.lastDiff, from: state.diffFrom }),
    setLastDiff: ({ diff, from }) => {
      state.lastDiff = diff
      state.diffFrom = from
    },
    hasClients: () => state.clients.size > 0,
    broadcast,
    log: (msg) => { process.stderr.write(msg) }
  })
  poller.start()

  // The token stays out of the client's logs.
  process.stderr.write(`marginalia: listening on ${result.host}:${result.port}\n`)
  process.stderr.write(`marginalia: watching ${dir}${base ? ` against ${base}` : ''}\n`)

  return serverUrl
}

let baseRequest = 0

// The latest request wins; an earlier one that finishes later is dropped.
async function setBase(base: string | undefined): Promise<void> {
  const request = ++baseRequest
  const { diff, from } = await getCurrentDiff(state.projectDir, base)
  if (request !== baseRequest) return
  state.base = base
  state.lastDiff = diff
  state.diffFrom = from
  broadcast({ type: 'diff', diff, base: base ?? null })
}

export async function stopServer(): Promise<void> {
  if (poller) {
    poller.stop()
    poller = null
  }
  if (httpServer) {
    for (const ws of state.clients) ws.close()
    state.clients.clear()
    await new Promise<void>((resolve) => httpServer!.close(() => resolve()))
    httpServer = null
  }
  serverUrl = ''
  state.lastDiff = ''
  state.diffFrom = ''
}

// MCP channel server


const { server: mcp, publishComment } = createMcpServer({
  broadcast,
  getUrl: () => serverUrl,
  getProjectDir: () => state.projectDir,
  mailbox: state.mailbox,
  threads: state.threads,
  version,
  startServer,
  stopServer,
  isRunning: () => httpServer !== null
})

// Start

function exitOnParentDisconnect(): void {
  watchParentDisconnect(process.stdin, process.stdout, process.stderr, () => {
    void stopServer().finally(() => process.exit(0))
  })
}

async function main(): Promise<void> {
  exitOnParentDisconnect()
  await mcp.connect(new StdioServerTransport())

  if (AUTO_START) {
    try {
      await startServer()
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
