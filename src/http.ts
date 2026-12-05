import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import type { Server as McpServer } from '@modelcontextprotocol/sdk/server/index.js'
import { CommentMailbox } from './comments.js'
import { listBaseSuggestions } from './refs.js'
import type { Thread, ThreadLog } from './threads.js'

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
}



// The commented code goes to the agent as an attribute; a long range or minified line shouldn't flood it.
const MAX_CODE_ATTR = 1000

export interface WebState {
  clients: Set<WebSocket>
  lastDiff: string
  diffFrom: string
  projectDir: string
  base?: string
  seq: number
  mailbox: CommentMailbox
  threads: ThreadLog
}

async function serveStatic(res: ServerResponse, filePath: string): Promise<void> {
  try {
    const content = await readFile(filePath)
    const ext = filePath.substring(filePath.lastIndexOf('.'))
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache'
    })
    res.end(content)
  } catch {
    res.writeHead(404)
    res.end('not found')
  }
}

function handleHttpRequest(uiDir: string, state: WebState) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`)

    if (url.pathname === '/') {
      return serveStatic(res, join(uiDir, 'index.html'))
    }

    const staticFile = url.pathname.replace(/^\//, '')
    if (/^[\w.-]+\.(css|js)$/.test(staticFile)) {
      return serveStatic(res, join(uiDir, staticFile))
    }

    if (url.pathname === '/api/diff') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ diff: state.lastDiff, projectDir: state.projectDir, base: state.base ?? null }))
      return
    }

    if (url.pathname === '/api/pending-comments') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(state.mailbox.drain())
      return
    }

    res.writeHead(404)
    res.end('not found')
  }
}


function sendThread(state: WebState, thread: Thread): void {
  const data = JSON.stringify({ type: 'thread', thread })
  for (const client of state.clients) {
    if (client.readyState === client.OPEN) client.send(data)
  }
}

export type PublishCommentFn = (content: string, meta: Record<string, string>) => void
export type SetBaseFn = (base: string | undefined) => Promise<void>

function handleWebSocketMessage(
  ws: WebSocket,
  state: WebState,
  mcp: McpServer,
  publishComment: PublishCommentFn,
  setBase: SetBaseFn,
  raw: Buffer
) {
  let msg: Record<string, unknown>
  try {
    msg = JSON.parse(raw.toString())
  } catch {
    return
  }

  switch (msg.type) {
    case 'comment': {
      const threadId = `t_${++state.seq}`
      const isFileLevel = Number(msg.line) === 0
      const meta: Record<string, string> = {
        type: isFileLevel ? 'file' : 'inline',
        file: String(msg.file),
        thread_id: threadId
      }
      if (!isFileLevel) {
        meta.line = String(msg.line)
        meta.side = String(msg.side)
        // Old-side lines number the file at this commit.
        if (state.base !== undefined) meta.base = state.diffFrom
        if (msg.start_line !== undefined) {
          meta.start_line = String(msg.start_line)
          meta.start_side = String(msg.start_side)
        }
        const code = typeof msg.code === 'string' ? msg.code : (msg.anchor as { text?: unknown } | undefined)?.text
        if (typeof code === 'string') meta.code = code.length > MAX_CODE_ATTR ? code.slice(0, MAX_CODE_ATTR) + '...' : code
      }
      const thread = state.threads.open({
        id: threadId,
        file: String(msg.file),
        ...(isFileLevel ? {} : { side: String(msg.side), anchor: msg.anchor }),
        ...(!isFileLevel && msg.start !== undefined && { start: msg.start, code: String(msg.code ?? '') })
      }, String(msg.text))
      publishComment(String(msg.text), meta)
      sendThread(state, thread)
      break
    }
    case 'thread_reply': {
      const threadId = String(msg.thread_id)
      const thread = state.threads.add(threadId, { from: 'user', text: String(msg.text), at: Date.now() })
      publishComment(String(msg.text), { type: 'thread_reply', thread_id: threadId })
      if (thread) sendThread(state, thread)
      break
    }
    case 'general': {
      const threadId = `t_${++state.seq}`
      const meta: Record<string, string> = { type: 'general', thread_id: threadId }
      const thread = state.threads.open({ id: threadId, file: null }, String(msg.text))
      publishComment(String(msg.text), meta)
      sendThread(state, thread)
      break
    }
    // The reviewer's own housekeeping: the agent is not told.
    case 'resolve': {
      const thread = state.threads.setResolved(String(msg.thread_id), msg.resolved === true)
      if (thread) sendThread(state, thread)
      break
    }
    case 'set_base': {
      const base = typeof msg.base === 'string' && msg.base.trim() ? msg.base.trim() : undefined
      setBase(base).catch((err) => {
        ws.send(JSON.stringify({ type: 'base_error', base: base ?? null, error: err instanceof Error ? err.message : String(err) }))
      })
      break
    }
    case 'list_bases': {
      void listBaseSuggestions(state.projectDir).then((suggestions) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'base_suggestions', suggestions }))
      })
      break
    }
    case 'permission_verdict': {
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
  state: WebState,
  mcp: McpServer,
  publishComment: PublishCommentFn,
  setBase: SetBaseFn
) {
  state.clients.add(ws)
  const agentName = getAgentDisplayName(mcp.getClientVersion()?.name)
  ws.send(JSON.stringify({ type: 'init', diff: state.lastDiff, projectDir: state.projectDir, base: state.base ?? null, agentName, threads: state.threads.list() }))
  ws.on('message', (raw: Buffer) => handleWebSocketMessage(ws, state, mcp, publishComment, setBase, raw))
  ws.on('close', () => { state.clients.delete(ws) })
}

export function createHttpServer(
  uiDir: string,
  state: WebState,
  mcp: McpServer,
  publishComment: PublishCommentFn,
  setBase: SetBaseFn
) {
  const httpServer = createServer(handleHttpRequest(uiDir, state))
  const wss = new WebSocketServer({ server: httpServer })
  wss.on('connection', (ws: WebSocket) => handleWebSocketConnection(ws, state, mcp, publishComment, setBase))
  // Swallow WSS errors that propagate from the underlying HTTP server
  // (e.g. EADDRINUSE during listen). The HTTP server's own error handler
  // is responsible for the actual error flow; we just need WSS to not
  // crash the process with an unhandled 'error' event.
  wss.on('error', () => {})
  return httpServer
}
