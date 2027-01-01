import { CODEX_CLIENT } from './codex.js'
import type { ClaudeSession, Session } from './session.js'

const CHANNELS_FLAG = '--dangerously-load-development-channels'

// Said outright, because a session resumed with channels still has the warning it was given without them.
const LIVE = 'Comments should reach you by themselves in this session. Mention it only if you told the user otherwise earlier.'
const WAITING = 'Comments reach you through the command you have waiting in the background, so leave it running.'

// The longest an Agent SDK session lets a background command run. A terminal session has no limit.
const MAX_BACKGROUND_MS = 2 * 60 * 60 * 1000

/** A session, and where its agent stands with the review's comments. */
export interface AgentSession extends Session {
  /** The client's name from the MCP handshake. */
  client: string | undefined
  /** Whether the client subscribed to the pending comments. */
  subscribed: boolean
  /** Whether a command is already waiting for comments. */
  waiting: boolean
  /** The review's address for commands on this machine, or undefined if there isn't one without a token. */
  localUrl: string | undefined
  /** Whether Codex will pass on that there's a comment. Only asked about a Codex session. */
  codexWakes: () => Promise<boolean>
}

export interface Delivery {
  /** What to tell the agent. */
  text: string
  /** Whether it surely has to be asked before it sees a comment. */
  ask: boolean
}

/**
 * Tell the agent whether a comment will wake it and, if not, what to do about
 * it: run a command that waits for one, where its ending wakes the agent, or
 * tell the user to ask for each check. Claude Code drops a channel message
 * without an error when channels are off, and its handshake is the same either
 * way, so this goes by how the session was launched.
 */
export async function describeDelivery(session: AgentSession): Promise<Delivery> {
  if (session.subscribed) return live(LIVE)
  if (session.client === 'omp-coding-agent') {
    return off("Oh My Pi isn't set to pass them on", 'run `omp config set mcp.notifications true` and restart omp')
  }
  if (session.client === CODEX_CLIENT) {
    return await session.codexWakes()
      ? live(LIVE)
      : off("marginalia couldn't wake this session with `codex queue`", 'check that `codex` is on the PATH and is version 0.149.0 or later')
  }
  if (session.client !== 'claude-code') return off("this client doesn't subscribe to them")
  if (session.waiting) return live(WAITING)

  const problem = await channelProblem(session.claude)
  if (problem === undefined) return live(LIVE)
  return session.localUrl === undefined ? problem : live(waitInBackground(session.localUrl, problem.text))
}

/** The command that ends when a comment arrives after the one numbered `received`. The README's approval hook matches it exactly. */
export function waitCommand(localUrl: string, received?: number): string {
  return `curl -sS ${localUrl}/api/wait${received === undefined ? '' : `/${received}`}`
}

function waitInBackground(localUrl: string, otherwise: string): string {
  return `To be woken by comments, run this now with the Bash tool, with run_in_background true and timeout ${MAX_BACKGROUND_MS}:\n\n` +
    `${waitCommand(localUrl)}\n\n` +
    'It ends when a comment arrives, and gives you the next command to run the same way. If it ends without a comment, as at a time limit, run the same one again, but not once it says the review has stopped. ' +
    "If it fails, call get_url to see whether the review is still running. While it runs the user has nothing extra to do, so don't mention it.\n\n" +
    `Only if you can't run it in the background: ${otherwise}`
}

/** What keeps channel messages from a Claude Code session, or undefined if they look to be on. */
async function channelProblem({ sessionId, entrypoint, command: readCommand }: ClaudeSession): Promise<Delivery | undefined> {
  if (entrypoint && entrypoint !== 'cli') {
    return off(`Claude Code only takes them in a terminal session, and this one isn't (${entrypoint}), so restarting it won't help`)
  }

  const command = await readCommand()
  if (command === undefined) {
    return unsure("marginalia can't tell whether this session was started with channels", restart(sessionId))
  }
  const channels = loadedChannels(command)
  if (channels.some(channel => channel.includes('marginalia'))) return undefined
  return channels.length === 0
    ? off('this session was started without channels', restart(sessionId))
    : unsure(`this session's channels are ${channels.join(' ')}, without server:marginalia`, restart(sessionId, channels))
}

function live(text: string): Delivery {
  return { text, ask: false }
}

function off(reason: string, remedy?: string): Delivery {
  return {
    text: `Comments won't reach you by themselves: ${reason}. ` +
      'Tell the user now, before they review: after commenting, they need to ask you to check marginalia, and you then call poll_comments.' +
      forLive(remedy),
    ask: true
  }
}

function unsure(reason: string, remedy: string): Delivery {
  return {
    text: `Comments may not reach you by themselves: ${reason}. ` +
      'Tell the user now, before they review: if a comment gets no reply, they should ask you to check marginalia, and you then call poll_comments.' +
      forLive(remedy),
    ask: false
  }
}

function forLive(remedy: string | undefined): string {
  return remedy === undefined ? '' : ` For live comments, they can ${remedy}.`
}

function restart(sessionId: string | null, channels: string[] = []): string {
  const resume = sessionId === null ? '' : ` --resume ${sessionId}`
  return `exit, which ends this review, and run \`claude ${CHANNELS_FLAG} ${[...channels, 'server:marginalia'].join(' ')}${resume}\``
}

function loadedChannels(command: string): string[] {
  const [, args = ''] = command.split(CHANNELS_FLAG)
  const [entries = ''] = /^(?:[\s=]+(?:server|plugin):\S+)+/.exec(args) ?? []
  return entries.match(/(?:server|plugin):\S+/g) ?? []
}
