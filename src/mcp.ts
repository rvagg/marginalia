import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  SubscribeRequestSchema,
  UnsubscribeRequestSchema
} from '@modelcontextprotocol/sdk/types.js'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { CommentMailbox, COMMENTS_RESOURCE_URI } from './comments.js'
import { describeDelivery, findClaudeCommand } from './delivery.js'
import { getAgentDisplayName } from './http.js'
import type { ThreadLog } from './threads.js'

export type BroadcastFn = (msg: Record<string, unknown>) => void

interface McpOptions {
  broadcast: BroadcastFn
  getUrl: () => string
  /** The address for commands on this machine, if one works without a token. */
  getLocalUrl: () => string | undefined
  getProjectDir: () => string
  mailbox: CommentMailbox
  threads: ThreadLog
  version: string
  /** Why no review is running, for the agent to relay. */
  notRunning: () => string
  startServer: (opts?: { dir?: string; base?: string; port?: number; host?: string }) => Promise<string>
  setTitle: (title: string) => void
  /** Called for each tool call but poll_comments, which a client may run on a loop. */
  noteActivity: () => void
  stopServer: () => Promise<void>
  isRunning: () => boolean
}

// Tool argument schemas

const StartArgs = z.object({
  dir: z.string().optional(),
  base: z.string().optional(),
  port: z.number().optional(),
  host: z.string().optional(),
  title: z.string().trim().max(120).optional()
}).strict()

const SetTitleArgs = z.object({
  title: z.string().trim().max(120)
}).strict()

const ReplyArgs = z.object({
  thread_id: z.string(),
  message_id: z.string().regex(/^[1-9]\d*$/),
  text: z.string().optional(),
  body: z.string().optional(),
  ephemeral: z.boolean().optional()
}).strict().refine(
  d => d.text || d.body,
  { message: 'reply requires "text" (or "body") parameter' }
).transform(d => ({
  thread_id: d.thread_id,
  message_id: Number(d.message_id),
  text: (d.text ?? d.body)!,
  ephemeral: d.ephemeral ?? false
}))

const ShowContextArgs = z.object({
  file: z.string(),
  startLine: z.number(),
  endLine: z.number(),
  label: z.string().optional()
}).strict()

function parseArgs<T>(schema: z.ZodType<T>, args: unknown): { ok: true; data: T } | { ok: false; error: string } {
  const result = schema.safeParse(args)
  if (result.success) return { ok: true, data: result.data }
  const issues = result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join(', ')
  return { ok: false, error: issues }
}

export function createMcpServer(opts: McpOptions) {
  const { broadcast, getUrl, getLocalUrl, getProjectDir, mailbox, threads, version, startServer, stopServer, setTitle, noteActivity, notRunning, isRunning } = opts

  const mcp = new Server(
    { name: 'marginalia', version },
    {
      capabilities: {
        tools: {},
        resources: { subscribe: true },
        experimental: {
          'claude/channel': {},
          'claude/channel/permission': {}
        }
      },
      instructions: [
        'Marginalia is a live code review UI.',
        'Use the start tool to launch the review server. All parameters are optional.',
        'Pass a title: a few words naming the work in this session, so the user can tell one review from another. Use the title the user gives, or else write one. Call set_title when the user asks for a new title or the work changes course.',
        'Do NOT guess or fill in the other parameters. Use defaults unless the user explicitly provides a directory, base, port, or host.',
        'After starting, give the user the URLs exactly as returned: one for this machine and, when listening beyond loopback, one with a ?t= token for other machines. get_url returns them again.',
        'If the user says "start marginalia on foo/" that means dir=foo/. If they say "on 0.0.0.0" that means host=0.0.0.0. If they say "against main" that means base=main. Only set what they mention.',
        `Code review comments arrive as <channel source="marginalia" ...> through channel notifications, the ${COMMENTS_RESOURCE_URI} resource, or poll_comments.`,
        'An inline comment names its file, line and side, and code holds the text of the commented line. A comment on a range of lines also has start_line and start_side for its first line; line and side name its last, and code holds every line. side="right" is the new version: an added or unchanged line, numbered as in the working tree. side="left" is the old version: a deleted line, numbered as in HEAD, or in the commit named by base when the comment carries one, so read it there (git show <commit>:<file>), not in the working tree.',
        `When notified that ${COMMENTS_RESOURCE_URI} changed, read mcp://${COMMENTS_RESOURCE_URI} to receive the pending comments.`,
        'IMPORTANT: Only use the reply tool when responding to <channel source="marginalia"> messages.',
        'If a message does NOT come from a <channel> tag, respond normally in the terminal.',
        'When you get a marginalia channel message, respond ONLY via the reply tool with its thread_id and message_id. Do not duplicate your response in the terminal.',
        'Replies support markdown. Every reply acknowledges delivered comments in that thread through message_id.',
        'Before taking action on a review comment, send an ephemeral reply so the user sees you are working on it while the thread remains active. Then send the final reply with the same message_id.',
        'When you edit files in response to review feedback, the reviewer sees changes automatically in the live diff view. Describe what you changed in your reply.',
        "start and get_url say whether comments will reach you by themselves, or give you a command to run in the background that ends when one arrives. When they won't reach you, or you can't run that command, always tell the user so with the URLs, in a sentence or two, including any command for them to run. When the user asks you to check marginalia, or to keep checking on a loop, call poll_comments."
      ].join(' ')
    }
  )

  // Tools

  let commentsSubscribed = false

  async function withDelivery(text: string): Promise<string> {
    const delivery = await describeDelivery({
      client: mcp.getClientVersion()?.name,
      subscribed: commentsSubscribed,
      waiting: mailbox.waiting,
      localUrl: getLocalUrl(),
      env: process.env,
      claudeCommand: findClaudeCommand
    })
    return `${text}\n\n${delivery}`
  }

  mcp.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [{
      uri: COMMENTS_RESOURCE_URI,
      name: 'Pending review comments',
      description: 'Unanswered comments from the Marginalia browser review UI.',
      mimeType: 'text/plain'
    }]
  }))

  mcp.setRequestHandler(ReadResourceRequestSchema, async ({ params }) => ({
    contents: [{
      uri: params.uri,
      mimeType: 'text/plain',
      text: params.uri === COMMENTS_RESOURCE_URI
        ? mailbox.read() || '(no pending comments)'
        : '(unknown resource)'
    }]
  }))

  mcp.setRequestHandler(SubscribeRequestSchema, async ({ params }) => {
    if (params.uri === COMMENTS_RESOURCE_URI) commentsSubscribed = true
    return {}
  })

  mcp.setRequestHandler(UnsubscribeRequestSchema, async ({ params }) => {
    if (params.uri === COMMENTS_RESOURCE_URI) commentsSubscribed = false
    return {}
  })

  mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'start',
        description: 'Start the marginalia review server. Give a title; set dir, base, port and host only when the user asked for them.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            dir: { type: 'string', description: 'Directory to watch for changes. Defaults to the current working directory.' },
            base: { type: 'string', description: 'Branch, tag or commit to review against. The diff starts at its merge-base with HEAD, like a pull request. Defaults to HEAD (or MARGINALIA_BASE env var).' },
            port: { type: 'number', description: 'Port number. Defaults to a random available port (or MARGINALIA_PORT env var).' },
            host: { type: 'string', description: 'Listen address. Defaults to 127.0.0.1 (or MARGINALIA_HOST env var).' },
            title: { type: 'string', description: "A few words naming this session's work, shown in the page and its tab: the user's choice, or yours. Kept when omitted." }
          }
        }
      },
      {
        name: 'set_title',
        description: "Rename this session's review, as shown in the page and its tab. An empty title clears it.",
        inputSchema: {
          type: 'object' as const,
          properties: {
            title: { type: 'string', description: "A few words naming this session's work" }
          },
          required: ['title']
        }
      },
      {
        name: 'stop',
        description: 'Stop the marginalia review server.',
        inputSchema: {
          type: 'object' as const,
          properties: {}
        }
      },
      {
        name: 'reply',
        description: 'Reply to a review comment thread and acknowledge delivered comments through message_id. Supports markdown. Set ephemeral:true for a temporary status message that gets replaced by the next reply.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            thread_id: { type: 'string', description: 'The thread_id from the comment' },
            message_id: { type: 'string', pattern: '^[1-9]\\d*$', description: 'The latest message_id being answered in this thread' },
            text: { type: 'string', description: 'Your response text (supports markdown)' },
            ephemeral: { type: 'boolean', description: 'If true, this is a temporary status that gets replaced by the next reply' }
          },
          required: ['thread_id', 'message_id', 'text']
        }
      },
      {
        name: 'get_url',
        description: 'Get the URL of the marginalia review UI.',
        inputSchema: {
          type: 'object' as const,
          properties: {}
        }
      },
      {
        name: 'show_context',
        description: 'Show a code snippet in the marginalia UI for context. Use when the user asks to see related code, call sites, definitions, etc.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            file: { type: 'string', description: 'File path relative to the project root' },
            startLine: { type: 'number', description: 'First line to show (1-based)' },
            endLine: { type: 'number', description: 'Last line to show (1-based)' },
            label: { type: 'string', description: 'Short description of why this snippet is relevant' }
          },
          required: ['file', 'startLine', 'endLine']
        }
      },
      {
        name: 'poll_comments',
        description: 'Check for pending review comments from the marginalia UI. Returns formatted comments or empty string if none. Use this when comments do not reach you by themselves.',
        inputSchema: {
          type: 'object' as const,
          properties: {}
        }
      }
    ]
  }))

  mcp.setRequestHandler(CallToolRequestSchema, async (req) => {
    if (req.params.name !== 'poll_comments') noteActivity()
    switch (req.params.name) {
      case 'start': {
        const parsed = parseArgs(StartArgs, req.params.arguments ?? {})
        if (!parsed.ok) return { content: [{ type: 'text', text: `error: ${parsed.error}` }] }
        try {
          const url = await startServer(parsed.data)
          return { content: [{ type: 'text', text: await withDelivery(`marginalia started at ${url}`) }] }
        } catch (err) {
          return { content: [{ type: 'text', text: `failed to start: ${err instanceof Error ? err.message : err}` }] }
        }
      }
      case 'set_title': {
        const parsed = parseArgs(SetTitleArgs, req.params.arguments)
        if (!parsed.ok) return { content: [{ type: 'text', text: `error: ${parsed.error}` }] }
        setTitle(parsed.data.title)
        return { content: [{ type: 'text', text: parsed.data.title ? `title set to "${parsed.data.title}"` : 'title cleared' }] }
      }
      case 'stop': {
        if (!isRunning()) {
          return { content: [{ type: 'text', text: notRunning() }] }
        }
        await stopServer()
        return { content: [{ type: 'text', text: 'marginalia stopped' }] }
      }
      case 'reply': {
        if (!isRunning()) {
          return { content: [{ type: 'text', text: notRunning() }] }
        }
        const parsed = parseArgs(ReplyArgs, req.params.arguments)
        if (!parsed.ok) return { content: [{ type: 'text', text: `error: ${parsed.error}` }] }
        const { thread_id, message_id, text, ephemeral } = parsed.data
        // A final reply joins the thread's record; an ephemeral one is shown only until replaced.
        const thread = ephemeral
          ? undefined
          : threads.add(thread_id, { from: 'assistant', text, at: Date.now(), name: getAgentDisplayName(mcp.getClientVersion()?.name) })
        broadcast(thread ? { type: 'thread', thread } : { type: 'reply', thread_id, text, ephemeral })
        mailbox.acknowledgeThrough(thread_id, message_id)
        return { content: [{ type: 'text', text: `replied to ${thread_id} through message ${message_id}${ephemeral ? ' (ephemeral)' : ''}` }] }
      }
      case 'get_url': {
        if (!isRunning()) {
          return { content: [{ type: 'text', text: notRunning() }] }
        }
        return { content: [{ type: 'text', text: await withDelivery(getUrl()) }] }
      }
      case 'show_context': {
        if (!isRunning()) {
          return { content: [{ type: 'text', text: notRunning() }] }
        }
        const parsed = parseArgs(ShowContextArgs, req.params.arguments)
        if (!parsed.ok) return { content: [{ type: 'text', text: `error: ${parsed.error}` }] }
        const { file, startLine, endLine, label } = parsed.data
        try {
          const fullPath = join(getProjectDir(), file)
          const content = await readFile(fullPath, 'utf-8')
          const lines = content.split('\n').slice(startLine - 1, endLine)
          broadcast({ type: 'context', file, startLine, endLine, label: label ?? '', lines: lines.join('\n') })
          return { content: [{ type: 'text', text: `showed ${file}:${startLine}-${endLine} in UI` }] }
        } catch (err) {
          return { content: [{ type: 'text', text: `failed to read ${file}: ${err}` }] }
        }
      }
      case 'poll_comments': {
        // A client polling a stopped review learns why once it has drained what's left.
        const comments = mailbox.drain() || (isRunning() ? '(no pending comments)' : notRunning())
        return { content: [{ type: 'text', text: comments }] }
      }
      default:
        throw new Error(`unknown tool: ${req.params.name}`)
    }
  })

  // Permission relay

  const PermissionRequestSchema = z.object({
    method: z.literal('notifications/claude/channel/permission_request'),
    params: z.object({
      request_id: z.string(),
      tool_name: z.string(),
      description: z.string(),
      input_preview: z.string()
    })
  })

  mcp.setNotificationHandler(PermissionRequestSchema, async ({ params }) => {
    broadcast({
      type: 'permission',
      request_id: params.request_id,
      tool_name: params.tool_name,
      description: params.description,
      input_preview: params.input_preview
    })
  })

  return {
    server: mcp,
    publishComment(content: string, meta: Record<string, string>): void {
      const comment = mailbox.add({ content, meta })
      if (!commentsSubscribed) {
        if (!mailbox.waitedOn) deliver(mcp, comment.content, comment.meta)
        return
      }
      void mcp.sendResourceUpdated({ uri: COMMENTS_RESOURCE_URI }).catch(err => {
        process.stderr.write(`marginalia: failed to notify comment resource update: ${err instanceof Error ? err.message : err}\n`)
      })
    }
  }
}

function deliver(mcp: Server, content: string, meta: Record<string, string>): void {
  void mcp.notification({
    method: 'notifications/claude/channel',
    params: { content, meta }
  })
}
