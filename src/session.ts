import { homedir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import { run } from './commands.js'

const CLAUDE_COMMAND = /^(?:\S*\/)?claude(?:\.exe)?(?=\s|$)/
// npx and shells can sit between Claude Code and this process.
const MAX_ANCESTORS = 6
const PS_TIMEOUT_MS = 1000

/**
 * An agent's session, as only a process it started can see it. Everything else
 * is given this, because code that looked for itself would find the wrong
 * folder and settings in a process that serves several sessions.
 */
export interface Session {
  /** The folder the agent works in. */
  dir: string
  /** What its reviews are against, unless they're started with another base. */
  base: string | undefined
  claude: ClaudeSession
}

/**
 * What Claude Code tells the processes it starts. Another agent started from
 * inside it passes on the first two, so they describe the session only when the
 * client is Claude Code.
 */
export interface ClaudeSession {
  /** What `claude --resume` takes. */
  sessionId: string | null
  /** How it was launched: `cli` in a terminal. */
  entrypoint: string | undefined
  /** Its command line, or undefined if that can't be read. */
  command: () => Promise<string | undefined>
}

/** A folder as seen from the session's. path.join would drop `link/..` without following the link. */
export function fromSession(session: Session, dir = '.'): string {
  return isAbsolute(dir) ? dir : `${session.dir}/${dir}`
}

/** A folder as its user would write it, with `~` for their home. */
export function fromHome(dir: string, home = homedir()): string {
  const path = relative(home, dir)
  return /^\.\.(?![^\\/])/.test(path) || isAbsolute(path) ? dir : join('~', path)
}

/** Describe the session that started this process. */
export function describeSession(): Session {
  const { MARGINALIA_BASE, CLAUDE_CODE_SESSION_ID, CLAUDE_CODE_ENTRYPOINT } = process.env
  return {
    dir: process.cwd(),
    base: MARGINALIA_BASE || undefined,
    claude: {
      sessionId: CLAUDE_CODE_SESSION_ID || null,
      entrypoint: CLAUDE_CODE_ENTRYPOINT,
      command: findClaudeCommand
    }
  }
}

/** Find the nearest Claude Code process above this one, and return its command line. */
async function findClaudeCommand(): Promise<string | undefined> {
  let pid = process.ppid
  for (let i = 0; i < MAX_ANCESTORS && pid > 0; i++) {
    let stdout: string
    try {
      ({ stdout } = await run('ps', ['-ww', '-o', 'ppid=,args=', '-p', String(pid)], { timeout: PS_TIMEOUT_MS }))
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
