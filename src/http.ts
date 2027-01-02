import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import { checkAccess, WS_PROTOCOL } from './access.js'
import type { Server as McpServer } from '@modelcontextprotocol/sdk/server/index.js'
import { waitCommand } from './delivery.js'
import { searchBases } from './refs.js'
import { vendorFile } from './vendor.js'
import { MAX_DIFF_BYTES, readNewVersion } from './diff.js'
import type { LiveDiff } from './live-diff.js'
import type { Review } from './review.js'
import { isPutAway, type Thread } from './threads.js'
import { countChanges } from './worktrees.js'

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
}



// The commented code goes to the agent as an attribute; a long range or minified line shouldn't flood it.
const MAX_CODE_ATTR = 1000

const MAX_CLIENT_ID = 64
// A comment reaches the agent's context and every tab; the page applies the same cap.
const MAX_COMMENT_BYTES = 64 * 1024
// A comment's anchor carries its line and context, which can be most of the
// largest diff served; a frame beyond this closes the connection.
const MAX_FRAME_BYTES = MAX_DIFF_BYTES + 1024 * 1024
const MAX_RECEIVED = 1000
const PING_MS = 30_000
// Enough for a large diff on a slow link, which holds up the answers behind it.
const MAX_MISSED_PINGS = 3
// A drawing's report quotes it, and goes to the agent.
const MAX_PROBLEMS = 12
const MAX_PROBLEM_LENGTH = 300

interface Anchor { line: number, text: string, before: string[], after: string[] }

// A line as the browser anchored it. Threads replay anchors to every tab, so
// only a well-formed one is kept.
function linePoint(side: unknown, anchor: unknown): { side: 'left' | 'right', anchor: Anchor } | undefined {
  const a = anchor as Partial<Anchor> | null | undefined
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string')
  if (!a || !Number.isInteger(a.line) || (a.line as number) < 1 || typeof a.text !== 'string' || !strings(a.before) || !strings(a.after)) return undefined
  return {
    side: side === 'left' ? 'left' : 'right',
    anchor: { line: a.line as number, text: a.text, before: a.before, after: a.after }
  }
}

function commitHash(value: unknown): string | undefined {
  return typeof value === 'string' && /^[0-9a-f]{40,64}$/.test(value) ? value : undefined
}

// The page talks only to this server: comment Markdown can't load or send
// anything elsewhere. Inline styles stay, as diff2html and the page set them.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'"
].join('; ')

// A drawing is a page the agent wrote, and may quote code from anywhere. Only
// marginalia's own script runs in it, and in an origin of its own, it can't
// reach the review page, its storage or the network.
const DRAWING_SECURITY_POLICY = [
  'sandbox allow-scripts',
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  'img-src data:',
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'"
].join('; ')

async function serveStatic(res: ServerResponse, filePath: string, policy = CONTENT_SECURITY_POLICY): Promise<void> {
  try {
    const content = await readFile(filePath)
    const ext = filePath.substring(filePath.lastIndexOf('.'))
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': policy
    })
    res.end(content)
  } catch {
    res.writeHead(404)
    res.end('not found')
  }
}

/** The diff a request names by its folder, or the first without one. */
function diffOf(review: Review, url: URL): LiveDiff | undefined {
  const dir = url.searchParams.get('dir')
  return dir === null ? review.diffs.values().next().value : review.diffs.get(dir)
}

function handleHttpRequest(uiDir: string, review: Review) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://x')

    if (url.pathname === '/') {
      return serveStatic(res, join(uiDir, 'index.html'))
    }

    if (url.pathname === '/drawing') {
      return serveStatic(res, join(uiDir, 'drawing.html'), DRAWING_SECURITY_POLICY)
    }

    const vendor = url.pathname.startsWith('/vendor/') && vendorFile(url.pathname.slice('/vendor/'.length))
    if (vendor) return serveStatic(res, vendor)

    const staticFile = url.pathname.replace(/^\//, '')
    if (/^[\w.-]+\.(css|js)$/.test(staticFile)) {
      // A drawing's frame has an origin of its own, where a module loads only with this.
      res.setHeader('Access-Control-Allow-Origin', '*')
      return serveStatic(res, join(uiDir, staticFile))
    }

    if (url.pathname.startsWith('/api/') && checkAccess(req, review.token) === 'deny') {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('forbidden: ask the agent for the marginalia URL\n')
      return
    }

    if (url.pathname === '/api/access') {
      res.writeHead(204)
      res.end()
      return
    }

    const diff = diffOf(review, url)
    if (url.pathname === '/api/diff' && diff) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ diff: diff.text, projectDir: diff.projectDir, base: diff.base ?? null }))
      return
    }

    // The whole of a changed file, for the lines its diff leaves out.
    if (url.pathname.startsWith('/api/blob/') && diff) {
      review.noteActivity()
      try {
        const text = await readNewVersion(diff.projectDir, diff.text, url.pathname.slice('/api/blob/'.length))
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ text }))
      } catch {
        res.writeHead(404)
        res.end('not found')
      }
      return
    }

    // The threads put away with a commit. The page gets only their IDs until it shows them.
    if (url.pathname.startsWith('/api/earlier/')) {
      review.noteActivity()
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ threads: review.threads.putAwayWith(url.pathname.slice('/api/earlier/'.length)) }))
      return
    }

    if (url.pathname === '/api/bases' && diff) {
      try {
        const found = await searchBases(diff.projectDir, url.searchParams.get('q')?.trim() ?? '')
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify(found))
      } catch {
        res.writeHead(500)
        res.end('search failed')
      }
      return
    }

    if (url.pathname === '/api/worktrees') {
      const closed = review.worktrees.map(({ dir }) => dir).filter(dir => !review.diffs.has(dir))
      const changes = await countChanges(closed)
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ changes }))
      return
    }

    if (url.pathname === '/api/pending-comments') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(review.mailbox.drain())
      return
    }

    // Holds the request until a comment arrives, for an agent that is woken when a background command ends.
    const wait = /^\/api\/wait(?:\/(\d+))?$/.exec(url.pathname)
    if (wait) {
      const giveUp = review.mailbox.wait(Number(wait[1] ?? 0), (text, last) => {
        const next = last === undefined ? ''
          : `\nOnce you have replied, run this in the background to wait for more:\n\n${waitCommand(`http://${req.headers.host}`, last)}\n`
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end(`${text}\n${next}`)
      })
      res.on('close', giveUp)
      return
    }

    res.writeHead(404)
    res.end('not found')
  }
}


function sendThread(review: Review, thread: Thread): void {
  review.broadcast({ type: 'thread', thread })
}

export type PublishCommentFn = (content: string, meta: Record<string, string>) => void

interface HttpOptions {
  publishComment: PublishCommentFn
  /** Adds a worktree that the page was offered to the review. Rejects with the reason if it can't. */
  openWorktree: (dir: string) => Promise<void>
  pingMs?: number
}

// The start of a text for the agent. Half an emoji would make a strict client refuse the whole message.
function cut(text: string, length: number): string {
  return text.slice(0, length).toWellFormed()
}

/** The folder a comment is about, and what the agent should know of it. */
function folderMeta(review: Review, dir: string): Record<string, string> {
  const note = review.diffs.get(dir)?.note
  return { dir, ...(note && { dir_note: note }) }
}

// A reviewer's comment, reply or general comment. Returns why it was refused, if it was.
function submit(review: Review, publishComment: PublishCommentFn, msg: Record<string, unknown>): string | undefined {
  if (Buffer.byteLength(String(msg.text)) > MAX_COMMENT_BYTES) return `the comment is over ${MAX_COMMENT_BYTES / 1024} KB`
  if (msg.type === 'thread_reply') {
    const threadId = String(msg.thread_id)
    const thread = review.threads.add(threadId, { from: 'user', text: String(msg.text), at: Date.now() })
    if (!thread) return "this thread isn't in the current review"
    publishComment(String(msg.text), { type: 'thread_reply', ...folderMeta(review, thread.dir), thread_id: threadId })
    sendThread(review, thread)
    return
  }

  const dir = String(msg.dir)
  const diff = review.diffs.get(dir)
  if (!diff) return "this folder isn't in the current review"
  switch (msg.type) {
    case 'comment': {
      const end = Number(msg.line) === 0 ? undefined : linePoint(msg.side, msg.anchor)
      const start = end && msg.start !== undefined ? linePoint(msg.start_side, (msg.start as { anchor?: unknown } | undefined)?.anchor) : undefined
      const commit = commitHash(msg.commit)
      const keptAt = msg.kept === true && Number.isSafeInteger(msg.kept_at) ? Number(msg.kept_at) : undefined
      const code = start && typeof msg.code === 'string' ? msg.code : end?.anchor.text
      const thread = review.threads.open({
        dir,
        file: String(msg.file),
        ...(end && { side: end.side, anchor: end.anchor, ...(commit && { commit }), ...(keptAt && { keptAt }) }),
        ...(start && { start, code })
      }, { from: 'user', text: String(msg.text), at: Date.now() })
      const meta: Record<string, string> = {
        type: end ? 'inline' : 'file',
        ...folderMeta(review, dir),
        file: String(msg.file),
        thread_id: thread.id
      }
      const drawing = review.drawings.get(String(msg.drawing))
      if (drawing) meta.drawing = drawing.file
      if (end && code !== undefined) {
        meta.line = String(end.anchor.line)
        meta.side = end.side
        // Old-side lines number the file at this commit. A kept copy's stays the one it was compared with.
        const base = commit ?? commitHash(msg.base) ?? (diff.base === undefined ? undefined : diff.from)
        if (base !== undefined) meta.base = base
        // Its line is numbered as in code a drawing kept, not as in the working tree.
        if (msg.kept === true) meta.kept = 'true'
        if (start) {
          meta.start_line = String(start.anchor.line)
          meta.start_side = start.side
        }
        meta.code = code.length > MAX_CODE_ATTR ? cut(code, MAX_CODE_ATTR) + '...' : code
      }
      publishComment(String(msg.text), meta)
      sendThread(review, thread)
      break
    }
    case 'general': {
      const drawing = review.drawings.get(String(msg.drawing))
      const thread = review.threads.open(
        { dir, file: null, ...(drawing && { drawing: { id: drawing.id, title: drawing.title } }) },
        { from: 'user', text: String(msg.text), at: Date.now() })
      publishComment(String(msg.text), { type: 'general', ...folderMeta(review, dir), thread_id: thread.id, ...(drawing && { drawing: drawing.file }) })
      sendThread(review, thread)
      break
    }
  }
  return undefined
}

// Keeps the most recent client_ids; a resend follows its original within seconds.
function remember(received: Set<string>, clientId: string): void {
  received.add(clientId)
  if (received.size > MAX_RECEIVED) received.delete(received.values().next().value!)
}

function handleWebSocketMessage(
  ws: WebSocket,
  review: Review,
  mcp: McpServer,
  { publishComment, openWorktree }: HttpOptions,
  raw: Buffer
) {
  let msg: Record<string, unknown>
  try {
    msg = JSON.parse(raw.toString())
  } catch {
    return
  }

  switch (msg.type) {
    case 'comment':
    case 'thread_reply':
    case 'general': {
      const clientId = typeof msg.client_id === 'string' && msg.client_id.length <= MAX_CLIENT_ID ? msg.client_id : undefined
      review.noteActivity()
      const error = clientId !== undefined && review.received.has(clientId) ? undefined : submit(review, publishComment, msg)
      if (clientId === undefined) break
      if (!error) remember(review.received, clientId)
      ws.send(JSON.stringify({ type: 'ack', client_id: clientId, ...(error && { error }) }))
      break
    }
    // Lets the page notice a connection that died while it had nothing to send.
    case 'ping':
      ws.send(JSON.stringify({ type: 'pong' }))
      break
    // The reviewer's own housekeeping: the agent is not told.
    case 'resolve': {
      review.noteActivity()
      const thread = review.threads.setResolved(String(msg.thread_id), msg.resolved === true)
      if (thread && !isPutAway(thread)) sendThread(review, thread)
      break
    }
    case 'drawing_report': {
      const problems = Array.isArray(msg.problems) ? msg.problems : []
      review.drawings.report(Number(msg.version), {
        width: Number(msg.width),
        problems: problems.slice(0, MAX_PROBLEMS).map(problem => cut(String(problem), MAX_PROBLEM_LENGTH))
      })
      break
    }
    case 'close_drawing': {
      review.noteActivity()
      const drawing = review.drawings.setClosed(String(msg.id), msg.closed === true)
      if (drawing) review.broadcast({ type: 'drawing_closed', id: drawing.id, closed: drawing.closed })
      break
    }
    case 'set_base': {
      review.noteActivity()
      const base = typeof msg.base === 'string' && msg.base.trim() ? msg.base.trim() : undefined
      const dir = String(msg.dir)
      review.diffs.get(dir)?.setBase(base).catch((err) => {
        ws.send(JSON.stringify({ type: 'base_error', dir, base: base ?? null, error: err instanceof Error ? err.message : String(err) }))
      })
      break
    }
    case 'open_folder': {
      review.noteActivity()
      const dir = String(msg.dir)
      openWorktree(dir).catch((err) => {
        ws.send(JSON.stringify({ type: 'folder_error', dir, error: err instanceof Error ? err.message : String(err) }))
      })
      break
    }
    case 'permission_verdict': {
      review.noteActivity()
      void mcp.notification({
        method: 'notifications/claude/channel/permission' as any,
        params: {
          request_id: String(msg.request_id),
          behavior: String(msg.behavior)
        }
      })
      break
    }
  }
}

export function getAgentDisplayName(clientName: string | undefined): string {
  const trimmed = clientName?.trim()
  if (!trimmed) return 'agent'
  return trimmed.toLowerCase().includes('claude') ? 'claude' : trimmed.slice(0, 48)
}

function handleWebSocketConnection(
  ws: WebSocket,
  review: Review,
  mcp: McpServer,
  options: HttpOptions
) {
  review.clients.add(ws)
  review.noteActivity()
  const agentName = getAgentDisplayName(mcp.getClientVersion()?.name)
  ws.send(JSON.stringify({ type: 'init', folders: [...review.diffs.values()].map(diff => diff.record()), agentName, reviewer: review.reviewer, threads: review.threads.list(), earlier: review.threads.earlier(), drawings: review.drawings.list(), worktrees: review.worktrees, pickup: review.pickup, instance: review.instance, title: review.title, session: review.session }))
  ws.on('message', (raw: Buffer) => handleWebSocketMessage(ws, review, mcp, options, raw))
  const stopPinging = dropWhenSilent(ws, options.pingMs ?? PING_MS)
  ws.on('close', () => {
    stopPinging()
    review.clients.delete(ws)
  })
}

// A page on a computer that sleeps never closes its connection, and would keep
// the diff polling. It reconnects by itself when it wakes.
function dropWhenSilent(ws: WebSocket, everyMs: number): () => void {
  let missed = 0
  ws.on('pong', () => { missed = 0 })
  const timer = setInterval(() => {
    if (missed === MAX_MISSED_PINGS) return ws.terminate()
    missed++
    ws.ping()
  }, everyMs)
  return () => { clearInterval(timer) }
}

export function createHttpServer(
  uiDir: string,
  review: Review,
  mcp: McpServer,
  options: HttpOptions
) {
  const httpServer = createServer(handleHttpRequest(uiDir, review))
  // The browser offers its token as a second subprotocol; only the plain one is echoed back.
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES, handleProtocols: protocols => protocols.has(WS_PROTOCOL) ? WS_PROTOCOL : false })
  // Refused before the handshake completes, so a stranger never receives init.
  httpServer.on('upgrade', (req, socket, head) => {
    if (checkAccess(req, review.token) === 'deny') {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    wss.handleUpgrade(req, socket, head, ws => handleWebSocketConnection(ws, review, mcp, options))
  })
  return httpServer
}
