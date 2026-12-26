import { execFile as execFileCb } from 'node:child_process'
import { promisify } from 'node:util'

const execFile = promisify(execFileCb)

const CHANNELS_FLAG = '--dangerously-load-development-channels'
const CLAUDE_COMMAND = /^(?:\S*\/)?claude(?:\.exe)?(?=\s|$)/
// npx and shells can sit between Claude Code and this process.
const MAX_ANCESTORS = 6
const PS_TIMEOUT_MS = 1000

// Said outright, because a session resumed with channels still has the warning it was given without them.
const LIVE = 'Comments should reach you by themselves in this session. Mention it only if you told the user otherwise earlier.'

export interface AgentSession {
  /** The client's name from the MCP handshake. */
  client: string | undefined
  /** Whether the client subscribed to the pending comments. */
  subscribed: boolean
  env: NodeJS.ProcessEnv
  /** The command line of the Claude Code process above this one, or undefined if it can't be read. */
  claudeCommand: () => Promise<string | undefined>
}

/**
 * Tell the agent whether a comment will wake it and, if not, why and what to
 * tell the user. Claude Code drops a channel message without an error when
 * channels are off, and its handshake is the same either way, so this goes by
 * how the session was launched.
 */
export async function describeDelivery(session: AgentSession): Promise<string> {
  if (session.subscribed) return LIVE
  if (session.client === 'omp-coding-agent') {
    return off("Oh My Pi isn't set to pass them on", 'run `omp config set mcp.notifications true` and restart omp')
  }
  if (session.client !== 'claude-code') return off("this client doesn't subscribe to them")

  const entrypoint = session.env.CLAUDE_CODE_ENTRYPOINT
  if (entrypoint && entrypoint !== 'cli') {
    return off(`Claude Code only takes them in a terminal session, and this one isn't (${entrypoint}), so restarting it won't help`)
  }

  const command = await session.claudeCommand()
  if (command === undefined) {
    return unsure("marginalia can't tell whether this session was started with channels", restart(session.env))
  }
  const channels = loadedChannels(command)
  if (channels.some(channel => channel.includes('marginalia'))) return LIVE
  return channels.length === 0
    ? off('this session was started without channels', restart(session.env))
    : unsure(`this session's channels are ${channels.join(' ')}, without server:marginalia`, restart(session.env, channels))
}

function off(reason: string, remedy?: string): string {
  return `Comments won't reach you by themselves: ${reason}. ` +
    'Tell the user now, before they review: after commenting, they need to ask you to check marginalia, and you then call poll_comments.' +
    forLive(remedy)
}

function unsure(reason: string, remedy: string): string {
  return `Comments may not reach you by themselves: ${reason}. ` +
    'Tell the user now, before they review: if a comment gets no reply, they should ask you to check marginalia, and you then call poll_comments.' +
    forLive(remedy)
}

function forLive(remedy: string | undefined): string {
  return remedy === undefined ? '' : ` For live comments, they can ${remedy}.`
}

function restart(env: NodeJS.ProcessEnv, channels: string[] = []): string {
  const resume = env.CLAUDE_CODE_SESSION_ID ? ` --resume ${env.CLAUDE_CODE_SESSION_ID}` : ''
  return `exit, which ends this review, and run \`claude ${CHANNELS_FLAG} ${[...channels, 'server:marginalia'].join(' ')}${resume}\``
}

function loadedChannels(command: string): string[] {
  const [, args = ''] = command.split(CHANNELS_FLAG)
  const [entries = ''] = /^(?:[\s=]+(?:server|plugin):\S+)+/.exec(args) ?? []
  return entries.match(/(?:server|plugin):\S+/g) ?? []
}

/** Find the nearest Claude Code process above this one and return its command line. */
export async function findClaudeCommand(): Promise<string | undefined> {
  let pid = process.ppid
  for (let i = 0; i < MAX_ANCESTORS && pid > 0; i++) {
    let stdout: string
    try {
      ({ stdout } = await execFile('ps', ['-ww', '-o', 'ppid=,args=', '-p', String(pid)], { timeout: PS_TIMEOUT_MS }))
    } catch {
      return undefined
    }
    const [, parent, command] = /^\s*(\d+)\s+(.*\S)/s.exec(stdout) ?? []
    if (command === undefined) return undefined
    if (CLAUDE_COMMAND.test(command)) return command
    pid = Number(parent)
  }
  return undefined
}
