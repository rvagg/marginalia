import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  SubscribeRequestSchema,
  UnsubscribeRequestSchema,
  type CallToolRequest,
  type CallToolResult
} from '@modelcontextprotocol/sdk/types.js'
import { readFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, resolve } from 'node:path'
import { z } from 'zod'
import { anchorLines, keepChanges, readCode, type DrawingCode, type LinePoint, type ThreadPlace } from './code.js'
import { CODEX_CLIENT, CodexWaker } from './codex.js'
import { CommandTimeout } from './commands.js'
import { COMMENTS_RESOURCE_URI, escapeXmlAttribute, escapeXmlText } from './comments.js'
import { describeDelivery } from './delivery.js'
import { repositoryRoot } from './diff.js'
import type { DrawingReport } from './drawings.js'
import { getAgentDisplayName } from './http.js'
import type { LiveDiff } from './live-diff.js'
import type { Review } from './review.js'
import { fromSession, type Session } from './session.js'
import type { Thread, ThreadMessage } from './threads.js'

const DIR = { type: 'string', description: 'The folder it is about, when several are open' }
const DRAWING_GUIDE = new URL('../ui/drawing-guide.md', import.meta.url)
const MAX_DRAWING_BYTES = 512 * 1024
// Long enough for a tab in the background, whose timers run slowly.
const DRAWN_TIMEOUT_MS = 5000
// Codex asks the user before each call of a tool that could destroy something or reach beyond the
// machine, and MCP has it assume both of a tool that doesn't say.
const ONLY_THE_PAGE = { destructiveHint: false, openWorldHint: false }
// Of the threads left at a commit, how many the agent is told of, and how much it's reminded it said in each.
const MAX_LEFT = 10
const MAX_QUOTE = 200

interface McpOptions {
  session: Session
  review: Review
  version: string
  getUrl: () => string
  /** The address for commands on this machine, if one works without a token. */
  getLocalUrl: () => string | undefined
  /** Returns what to tell the agent. */
  startServer: (opts?: { dir?: string; base?: string; port?: number; host?: string }, signal?: AbortSignal) => Promise<string>
  /** Returns whether there was a review to stop. */
  stopServer: (signal?: AbortSignal) => Promise<boolean>
  isRunning: () => boolean
  /** Why no review is running, for the agent to relay. */
  notRunning: () => string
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

const Side = z.enum(['left', 'right'])

const Dir = z.string().min(1).optional()

const CommentArgs = z.object({
  file: z.string().min(1),
  line: z.number().int().positive(),
  side: Side.optional(),
  start_line: z.number().int().positive().optional(),
  start_side: Side.optional(),
  text: z.string().trim().min(1),
  dir: Dir
}).strict()

const ShowContextArgs = z.object({
  file: z.string().min(1),
  startLine: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
  ref: z.string().trim().min(1).optional(),
  label: z.string().optional(),
  thread_id: z.string().optional(),
  dir: Dir
}).strict()

const DrawArgs = z.object({
  file: z.string().min(1),
  title: z.string().trim().min(1).max(60),
  thread_id: z.string().optional(),
  dir: Dir
}).strict()

function parseArgs<T>(schema: z.ZodType<T>, args: unknown): { ok: true; data: T } | { ok: false; error: string } {
  const result = schema.safeParse(args)
  if (result.success) return { ok: true, data: result.data }
  const issues = result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join(', ')
  return { ok: false, error: issues }
}

// Always in the agent's context. Clients cut long instructions: Claude Code at
// 4,096 characters, or 2,048 in older versions, and Codex asks that the first
// 512 stand alone. What matters most therefore comes first.
const INSTRUCTIONS = `Marginalia is a review page the user has open in a browser beside this session: a live diff they comment on, and tabs where you can show them code, tables and diagrams. When asked for marginalia, call start with a title, a few words naming this session's work, and only those other options the user named, apart from dir below. Give the user the URLs it returns, exactly as written.

WHICH FOLDER
The user reviews your changes there, so the folder you make them in has to be open. start opens the folder this session started in, unless you give a dir. So if your changes are in another worktree, give that as dir. If a review is already running when you begin work in one, call start with it then, without being asked: it gets a tab of its own. Don't start a review for this if none is running.

ANSWERING COMMENTS
A comment arrives as a <channel source="marginalia"> message. Write your answer with the reply tool, using its thread_id and message_id, and don't repeat it in the terminal. If it takes any work, first send an ephemeral reply saying what you're doing, then do the work, then send a final reply saying what you found or changed. The diff follows your edits by itself.
Answer a request made in the terminal in the terminal, never with reply. You can open tabs and start threads for both.

STARTING THREADS
When the user asks you to review code, or to point something out in it, put each point on its line with the comment tool: one point to a thread, in a sentence or two. If the trouble is that something was removed, that's the deleted line. Then say in the terminal what matters most, without listing them all again. Don't start threads to explain your own changes. An answer reaches you as a comment with that thread_id. Only the user resolves a thread.

SHOWING THINGS
Open a tab when the user asks to see something, or when it answers better than prose:
- One file, or one part of it: show_context.
- Code from several places, such as every caller of a function or two versions side by side: draw.
- How parts connect, what happens in what order, how options or numbers compare, or which files to review first: draw.
Call drawing_guide once, before your first drawing. When answering a comment, pass its thread_id and the thread links to the tab. Code in a tab follows your edits by itself, so don't open it again to refresh it. To show an older version, give a ref: a commit, tag or branch. To keep a copy of code before you change it, give the ref "now".

WHERE A COMMENT POINTS
An inline comment has file, line, side and code, the text of that line. For a range, start_line and start_side give the first line, line and side the last, and code holds them all. side="right" is the new version, numbered as in the working tree. side="left" is an old version, either a deleted line or code you showed at a ref: read it with git show <commit>:<file>, where the commit is base, or HEAD without one.
dir is the folder it's about, or that was on show for a general comment. You get it when several are open, and then give it to comment, show_context and draw.
drawing means the comment was made on a tab, and names the file you drew or showed there. If the comment also has a line, it's about that code, not the drawing. With kept="true" it's about a copy, either code you kept with the ref "now" or code that has since been deleted, and side="right" is numbered as in that copy, not the working tree. Look for code in the file to find its place, or if an edit removed it, for the lines that were around it.

RECEIVING COMMENTS
start and get_url say whether comments will reach you by themselves. If not, do what they say: run the command they give in the background, or tell the user to ask you to check. When asked to check, call poll_comments. When notified that ${COMMENTS_RESOURCE_URI} changed, read mcp://${COMMENTS_RESOURCE_URI}.`

export function createMcpServer({ session, review, version, getUrl, getLocalUrl, startServer, stopServer, isRunning, notRunning }: McpOptions) {
  const { mailbox, threads, drawings } = review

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
      instructions: INSTRUCTIONS
    }
  )

  // Tools

  let commentsSubscribed = false
  const codex = new CodexWaker(mailbox, arrived => { if (!commentsSubscribed) review.setAsk(!arrived) })

  function isCodex(): boolean {
    return mcp.getClientVersion()?.name === CODEX_CLIENT
  }

  async function checkDelivery(): Promise<string> {
    const subscribed = commentsSubscribed
    const { text, ask } = await describeDelivery({
      ...session,
      client: mcp.getClientVersion()?.name,
      subscribed,
      waiting: mailbox.waiting,
      localUrl: getLocalUrl(),
      codexWakes: () => codex.works()
    })
    // That can take seconds, and the client may have subscribed or unsubscribed since it began.
    if (commentsSubscribed !== subscribed) return checkDelivery()
    review.setAsk(ask)
    return text
  }

  async function withDelivery(text: string): Promise<string> {
    return `${text}\n\n${await checkDelivery()}`
  }

  /** Signal each comment once, by the one way that suits the client. Until that's known, comments wait. */
  function signalComments(): void {
    const unknown = mcp.getClientVersion() === undefined || (isCodex() && codex.thread === undefined)
    if (unknown && !commentsSubscribed) return
    const comments = mailbox.takeUnsignalled()
    if (!comments.length) return

    if (commentsSubscribed) {
      void mcp.sendResourceUpdated({ uri: COMMENTS_RESOURCE_URI }).catch(err => {
        process.stderr.write(`marginalia: failed to notify comment resource update: ${err instanceof Error ? err.message : err}\n`)
      })
    } else if (mailbox.waitedOn) {
      // The command that waits is the signal.
    } else if (isCodex()) {
      void codex.wake()
    } else {
      for (const { content, meta } of comments) deliver(mcp, content, meta)
    }
  }

  function setSubscribed(subscribed: boolean): void {
    commentsSubscribed = subscribed
    if (isRunning()) void checkDelivery()
    signalComments()
  }

  // A review that starts by itself can be up, and have comments, before the client has said what it is.
  mcp.oninitialized = () => {
    if (isRunning()) void checkDelivery()
    signalComments()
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
    if (params.uri === COMMENTS_RESOURCE_URI) setSubscribed(true)
    return {}
  })

  mcp.setRequestHandler(UnsubscribeRequestSchema, async ({ params }) => {
    if (params.uri === COMMENTS_RESOURCE_URI) setSubscribed(false)
    return {}
  })

  mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'start',
        description: 'Start the marginalia review server, or add another folder to the review that is running, as a tab. Give a title. Set dir for a folder the user named, or a worktree you are changing files in. Set base, port and host only when the user asked for them.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            dir: { type: 'string', description: 'Directory to watch for changes, such as another worktree. Defaults to the folder this session started in. One that is already open is left as it is.' },
            base: { type: 'string', description: 'Branch, tag or commit to review against, as in "against main". The diff starts at its merge-base with HEAD, like a pull request. Defaults to HEAD (or MARGINALIA_BASE env var).' },
            port: { type: 'number', description: 'Port number. Defaults to a random available port (or MARGINALIA_PORT env var).' },
            host: { type: 'string', description: 'Listen address. Defaults to 127.0.0.1 (or MARGINALIA_HOST env var).' },
            title: { type: 'string', description: "A few words naming this session's work, shown in the page and its tab: the user's choice, or yours. Kept when omitted." }
          }
        }
      },
      {
        name: 'set_title',
        annotations: ONLY_THE_PAGE,
        description: "Rename this session's review, as shown in the page and its tab, when the user asks or the work changes course. An empty title clears it.",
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
        description: 'Stop the marginalia review server. This closes every folder and clears all threads and drawings.',
        inputSchema: {
          type: 'object' as const,
          properties: {}
        }
      },
      {
        name: 'reply',
        annotations: ONLY_THE_PAGE,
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
        name: 'comment',
        annotations: ONLY_THE_PAGE,
        description: "Start a thread on a line of code, or a range, for the user to answer and resolve. For each point you'd make when they ask for a review, or to have something pointed out. To answer their own comment, use reply. The code can be any in the project, in the diff or not. Returns the lines it's on, so check they're the ones you meant.",
        inputSchema: {
          type: 'object' as const,
          properties: {
            file: { type: 'string', description: 'File path relative to the project root' },
            line: { type: 'number', description: 'The line, or the last line of a range, as numbered in the file now (1-based). For a deleted line, its old number, with side "left".' },
            side: { type: 'string', enum: ['left', 'right'], description: '"left" for a line the diff deletes, which is where to say that it was needed. Defaults to "right", for any other.' },
            start_line: { type: 'number', description: 'The first line of a range' },
            start_side: { type: 'string', enum: ['left', 'right'], description: 'The side start_line is on. Defaults to that of line.' },
            text: { type: 'string', description: 'Your comment (supports markdown)' },
            dir: DIR
          },
          required: ['file', 'line', 'text']
        }
      },
      {
        name: 'get_url',
        annotations: ONLY_THE_PAGE,
        description: 'Get the URLs of the running review, which commit its diff starts from, and whether comments will reach you by themselves. When the user needs a URL, give it exactly as written.',
        inputSchema: {
          type: 'object' as const,
          properties: {}
        }
      },
      {
        name: 'show_context',
        annotations: ONLY_THE_PAGE,
        description: "Show the user one file from the project, or one part of it, in a tab beside the diff, drawn as the diff draws code. They can comment on its lines. It works whether or not the file is in the diff. The tab follows your edits by itself, unless you give a ref. For code from several places, or two versions side by side, use draw.",
        inputSchema: {
          type: 'object' as const,
          properties: {
            file: { type: 'string', description: 'File path relative to the project root' },
            startLine: { type: 'number', description: 'First line to show (1-based). Omit both lines for the whole file.' },
            endLine: { type: 'number', description: 'Last line to show (1-based)' },
            ref: { type: 'string', description: 'Omit it for the current code, which follows edits. A commit, tag or branch shows the file as it is there; line numbers are then that version\'s. A branch means its latest commit when you call this, so for the code before this branch use the commit from git merge-base. "now" keeps a copy of the code as it is at this moment, uncommitted changes included, to compare with after you edit it.' },
            label: { type: 'string', description: 'A sentence on what to look at, shown above the code' },
            thread_id: { type: 'string', description: 'The thread_id of the comment this answers, if there is one. The thread links to the code.' },
            dir: DIR
          },
          required: ['file']
        }
      },
      {
        name: 'drawing_guide',
        annotations: ONLY_THE_PAGE,
        description: 'How to write a drawing for the draw tool: its colours, ready-made styles and rules. Read it before your first drawing.',
        inputSchema: {
          type: 'object' as const,
          properties: {}
        }
      },
      {
        name: 'draw',
        annotations: ONLY_THE_PAGE,
        description: 'Show the user a diagram, a table, or code from several places, in a tab beside the diff, from an HTML file you have written. Read drawing_guide before your first. Drawing the same file again updates its tab. Code in it follows your edits by itself, so draw again only to change the drawing, with its line numbers brought up to date. Returns what looks wrong in the browser, such as text that does not fit its box, or says that no browser was open to check it.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            file: { type: 'string', description: 'Path of the HTML file. Keep it outside the project, or it becomes part of the diff.' },
            title: { type: 'string', maxLength: 60, description: 'A few words naming the drawing, for its tab' },
            thread_id: { type: 'string', description: 'The thread_id of the comment this answers, if there is one. The thread links to the drawing. A new drawing opens in front of the user, unless the comment is on a file or a tab: then the new tab waits, so that it does not cover the thread.' },
            dir: DIR
          },
          required: ['file', 'title']
        }
      },
      {
        name: 'poll_comments',
        annotations: ONLY_THE_PAGE,
        description: 'Check for pending review comments from the marginalia UI. Returns the comments, or "(no pending comments)". Use this when comments do not reach you by themselves.',
        inputSchema: {
          type: 'object' as const,
          properties: {}
        }
      }
    ]
  }))

  /** A message of the agent's, for a thread. */
  function agentMessage(text: string): ThreadMessage {
    return { from: 'assistant', text, at: Date.now(), name: getAgentDisplayName(mcp.getClientVersion()?.name) }
  }

  /** What to say when the review a call began with has closed since, so that nothing meant for it goes in the next. */
  function describeClosed(): string {
    return isRunning() ? 'error: marginalia was started again during this call, so it did nothing. Call it again if it still applies.' : notRunning()
  }

  /**
   * The diff a call is about: that of the folder it names, or of the one its
   * file is in, or else of the one that all the `hints` give. With a single
   * folder open there's no need to say. Rejects with the reason, for the agent.
   */
  async function findDiff({ dir, file = '', hints = [] }: { dir?: string, file?: string, hints?: Array<string | undefined> }): Promise<LiveDiff> {
    // A copy, as the review can stop during a lookup and start again on the same folder.
    const diffs = new Map(review.diffs)
    const rootOf = (path: string) => repositoryRoot(path).catch((err: Error) => {
      if (err instanceof CommandTimeout) throw err
      return path
    })
    if (dir !== undefined) {
      const root = await rootOf(fromSession(session, dir))
      const diff = diffs.get(root)
      if (diff) return diff
      throw new Error(`${root} isn't open, only ${review.folders}. To add it, call start with it as dir`)
    }
    const [first, ...others] = diffs.values()
    if (first && !others.length) return first
    const hinted = new Set(hints.filter(hint => hint !== undefined))
    const [hint = ''] = hinted.size === 1 ? hinted : []
    const diff = (isAbsolute(file) ? diffs.get(await rootOf(dirname(file))) : undefined) ?? diffs.get(hint)
    if (diff) return diff
    throw new Error(`several folders are open, so say which one with dir: ${review.folders}`)
  }

  /** Shows a drawing, its HTML read from `file` unless given, and says how it came out. */
  async function present({ diff, file, title, html, kept, thread_id }: { diff: LiveDiff, file: string, title: string, html?: string, kept?: DrawingCode['sources'], thread_id?: string }): Promise<string> {
    if (diff.closed) return describeClosed()
    const thread = thread_id === undefined ? undefined : threads.get(thread_id)
    if (thread_id !== undefined && !thread) return `error: this review has no thread ${thread_id}`
    try {
      html ??= await readFile(file, 'utf-8')
    } catch (err) {
      return `failed to read ${file}: ${err instanceof Error ? err.message : err}`
    }
    if (Buffer.byteLength(html) > MAX_DRAWING_BYTES) return `error: the drawing is over ${MAX_DRAWING_BYTES / 1024} KB`
    let code: DrawingCode
    try {
      code = await readCode(diff.projectDir, html, kept)
    } catch (err) {
      return `error: ${err instanceof Error ? err.message : err}`
    }
    if (diff.closed) return describeClosed()
    const drawing = drawings.show(diff.projectDir, file, title, html, code)
    if (Object.keys(code.excerpts).length) {
      // The page takes the changes in the code from its diff, which may not have an edit made just now.
      keepChanges(code, await diff.refresh())
      // Nor may the code, if the edit came after it was read.
      drawings.update(await drawings.follow(diff.projectDir, [drawing.id]))
      if (diff.closed) return describeClosed()
    }
    const drawn = review.hasPage() ? drawings.drawn(drawing.version, DRAWN_TIMEOUT_MS) : undefined
    // Opening over the diff, or over another drawing, would hide the thread the reviewer is reading.
    review.broadcast({ type: 'drawing', drawing, open: !thread?.file && !thread?.drawing })
    const linked = thread && threads.addDrawing(thread.id, { ...agentMessage(''), drawing: { id: drawing.id, title } })
    if (linked) review.broadcast({ type: 'thread', thread: linked })
    return describeDrawn(title, drawn && { report: await drawn })
  }

  mcp.setRequestHandler(CallToolRequestSchema, async (req, { signal }) => {
    const thread = req.params._meta?.threadId
    if (codex.thread === undefined && isCodex() && typeof thread === 'string') {
      codex.thread = thread
      if (isRunning()) void checkDelivery()
    }
    const result = await callTool(req, signal)
    // Those that waited for the thread to be known, unless the call fetched them.
    if (isRunning()) signalComments()
    // Told here, the agent isn't woken for it. The result of a cancelled call isn't sent.
    const left = isRunning() && !signal.aborted ? threads.takeLeft() : []
    if (left.length) result.content.push({ type: 'text', text: describeLeft(left, review.diffs.size > 1) })
    return result
  })

  async function callTool(req: CallToolRequest, signal: AbortSignal): Promise<CallToolResult> {
    if (req.params.name !== 'poll_comments') review.noteActivity()
    switch (req.params.name) {
      case 'start': {
        const parsed = parseArgs(StartArgs, req.params.arguments ?? {})
        if (!parsed.ok) return { content: [{ type: 'text', text: `error: ${parsed.error}` }] }
        try {
          return { content: [{ type: 'text', text: await withDelivery(await startServer(parsed.data, signal)) }] }
        } catch (err) {
          return { content: [{ type: 'text', text: `failed to start: ${err instanceof Error ? err.message : err}` }] }
        }
      }
      case 'set_title': {
        const parsed = parseArgs(SetTitleArgs, req.params.arguments)
        if (!parsed.ok) return { content: [{ type: 'text', text: `error: ${parsed.error}` }] }
        review.setTitle(parsed.data.title)
        return { content: [{ type: 'text', text: parsed.data.title ? `title set to "${parsed.data.title}"` : 'title cleared' }] }
      }
      case 'stop': {
        // This waits for a start still on its way, so there can be one to stop though none is running yet.
        return { content: [{ type: 'text', text: await stopServer(signal) ? 'marginalia stopped' : notRunning() }] }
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
          : threads.add(thread_id, agentMessage(text))
        const returned = ephemeral ? threads.bringBack(thread_id) : undefined
        if (returned) review.broadcast({ type: 'thread', thread: returned })
        review.broadcast(thread ? { type: 'thread', thread } : { type: 'reply', thread_id, text, ephemeral })
        mailbox.acknowledgeThrough(thread_id, message_id)
        return { content: [{ type: 'text', text: `replied to ${thread_id} through message ${message_id}${ephemeral ? ' (ephemeral)' : ''}` }] }
      }
      case 'comment': {
        if (!isRunning()) {
          return { content: [{ type: 'text', text: notRunning() }] }
        }
        const parsed = parseArgs(CommentArgs, req.params.arguments)
        if (!parsed.ok) return { content: [{ type: 'text', text: `error: ${parsed.error}` }] }
        const { text, dir, ...lines } = parsed.data
        let live: LiveDiff | undefined
        try {
          live = await findDiff({ dir, file: lines.file })
          // The page looks for the lines in its diff, which may not have an edit made just now.
          const { diff } = await live.refresh()
          const { inDiff, ...place } = await anchorLines(live.projectDir, diff, lines)
          if (live.closed) return { content: [{ type: 'text', text: describeClosed() }] }
          const thread = threads.open({ dir: live.projectDir, ...place }, agentMessage(text))
          review.broadcast({ type: 'thread', thread })
          return { content: [{ type: 'text', text: describeThread(thread.id, place, inDiff) }] }
        } catch (err) {
          // A diff that has closed is empty, so a line it deletes isn't found.
          return { content: [{ type: 'text', text: live?.closed ? describeClosed() : `error: ${err instanceof Error ? err.message : err}` }] }
        }
      }
      case 'get_url': {
        if (!isRunning()) {
          return { content: [{ type: 'text', text: notRunning() }] }
        }
        return { content: [{ type: 'text', text: await withDelivery(`${getUrl()}\n\n${[...review.diffs.values()].map(diff => diff.describe()).join('\n')}`) }] }
      }
      case 'show_context': {
        const parsed = parseArgs(ShowContextArgs, req.params.arguments)
        if (!parsed.ok) return { content: [{ type: 'text', text: `error: ${parsed.error}` }] }
        if (!isRunning()) return { content: [{ type: 'text', text: notRunning() }] }
        const { file, startLine, endLine, ref, label = '', thread_id, dir } = parsed.data
        const part = (startLine ?? endLine) ? `:${startLine ?? 1}-${endLine ?? ''}` : ''
        const at = ref === undefined ? '' : ref === 'now' ? ' (snapshot)' : `@${ref}`
        const html = `<div data-code="${escapeXmlAttribute(file + part)}"${ref ? ` data-ref="${escapeXmlAttribute(ref)}"` : ''}>${escapeXmlText(label)}</div>`
        // Each part and version has its own tab, so that a thread's link stays with the lines it was about.
        const text = await findDiff({ dir, file, hints: [threads.get(thread_id ?? '')?.dir] })
          .then(diff => present({ diff, file: resolve(diff.projectDir, file) + part + at, title: basename(file) + part + at, html, thread_id }))
          .catch((err: Error) => `error: ${err.message}`)
        return { content: [{ type: 'text', text }] }
      }
      case 'drawing_guide':
        return { content: [{ type: 'text', text: await readFile(DRAWING_GUIDE, 'utf-8') }] }
      case 'draw': {
        const parsed = parseArgs(DrawArgs, req.params.arguments)
        if (!parsed.ok) return { content: [{ type: 'text', text: `error: ${parsed.error}` }] }
        if (!isRunning()) return { content: [{ type: 'text', text: notRunning() }] }
        const { dir, thread_id } = parsed.data
        // A relative path names a drawing only if it's the same file from every folder.
        const drawn = drawings.list().filter(({ file }) => [...review.diffs.keys()].every(dir => resolve(dir, parsed.data.file) === file))
        const text = await findDiff({ dir, hints: [...drawn.map(({ dir }) => dir), threads.get(thread_id ?? '')?.dir] }).then(diff => {
          const file = resolve(diff.projectDir, parsed.data.file)
          // Correcting a note beside code that was kept must not replace that code with today's.
          return present({ ...parsed.data, diff, file, kept: drawings.of(diff.projectDir, file)?.code.sources })
        }).catch((err: Error) => `error: ${err.message}`)
        return { content: [{ type: 'text', text }] }
      }
      case 'poll_comments': {
        // A client polling a stopped review learns why once it has drained what's left.
        const comments = mailbox.drain() || (isRunning() ? '(no pending comments)' : notRunning())
        return { content: [{ type: 'text', text: comments }] }
      }
      default:
        throw new Error(`unknown tool: ${req.params.name}`)
    }
  }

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
    review.broadcast({
      type: 'permission',
      request_id: params.request_id,
      tool_name: params.tool_name,
      description: params.description,
      input_preview: params.input_preview
    })
  })

  return {
    server: mcp,
    checkDelivery,
    publishComment(content: string, meta: Record<string, string>): void {
      mailbox.add({ content, meta })
      signalComments()
    }
  }
}

/** Tells the agent which lines its thread is on, as it may have counted them wrongly. */
function describeThread(id: string, { file, start, code, ...end }: ThreadPlace, inDiff: boolean): string {
  const describe = ({ side, anchor }: LinePoint) => `${side} ${anchor.line}: ${anchor.text}`
  const lines = [...(start ? [describe(start)] : []), ...(code && code.split('\n').length > 2 ? ['...'] : []), describe(end)]
  return `Started thread ${id} on ${file}:\n${lines.join('\n')}` +
    (inDiff ? '' : "\n\nThe file isn't in the diff, so the thread is only in the Comments panel. If the user needs to see the code around it, open that with show_context and the thread shows there too.")
}

/** Tells the agent which threads a commit put away unresolved, and in which folder if there are `several`. */
function describeLeft(threads: Thread[], several: boolean): string {
  const byLastMessage = threads.toSorted((a, b) => a.messages.at(-1)!.at - b.messages.at(-1)!.at)
  const lines = byLastMessage.slice(-MAX_LEFT).map(({ id, dir, file, messages }) => {
    const { text, drawing } = messages.at(-1)!
    return `- ${id}${file === null ? '' : ` on ${quote(file)}`}${several ? ` in ${quote(dir)}` : ''}, ${messages.some(({ from }) => from === 'user') ? 'where you answered' : 'which you started'}: "${quote(drawing ? `(the tab "${drawing.title}")` : text)}"`
  })
  const more = threads.length - lines.length
  return `A commit has put away these threads, which the user hadn't resolved. You had the last word in each:\n${lines.join('\n')}${more ? `\n- and ${more} before these` : ''}\n\nThis is for your information, and isn't in itself a reason to act. But if it mattered that the user saw one, because it asks them something or raises a problem that the commit still has, remind them in a sentence as part of your next answer.`
}

/** Text on one line that can't pass for a comment. If it's long it loses its middle, so that a question at the end is kept. */
function quote(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return escapeXmlText(line.length > MAX_QUOTE ? `${line.slice(0, MAX_QUOTE / 2)} ... ${line.slice(-MAX_QUOTE / 2)}`.toWellFormed() : line)
}

/** Tells the agent how its drawing came out. Without `page`, no browser has the review open. */
function describeDrawn(title: string, page: { report: DrawingReport | undefined } | undefined): string {
  if (!page) return `"${title}" is ready, but no browser has the review open, so it hasn't been checked. The user will see it when they open the page.`
  if (!page.report) return `"${title}" was sent to the browser, which didn't report back, so it hasn't been checked. Its tab may be in the background.`
  const { width, problems } = page.report
  const shown = `"${title}" is in the browser, drawn ${width}px wide.`
  if (!problems.length) return `${shown} The page found no problems with it.`
  return `${shown} Fix these, then draw it again:\n${problems.map(problem => `- ${problem}`).join('\n')}`
}

function deliver(mcp: Server, content: string, meta: Record<string, string>): void {
  void mcp.notification({
    method: 'notifications/claude/channel',
    params: { content, meta }
  })
}
