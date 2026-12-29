import { execFile as execFileCb } from 'node:child_process'
import { promisify } from 'node:util'

const execFile = promisify(execFileCb)

// The review waits for this, so a command that hangs mustn't hold it up.
const TIMEOUT_MS = 500

// From local settings only: none of these goes online or reads a token.
const SOURCES: Array<[command: string, ...args: string[]]> = [
  ['gh', 'config', 'get', '-h', 'github.com', 'user'],
  ['git', 'config', 'github.user'],
  // A name rather than a username, but better than none.
  ['git', 'config', 'user.name']
]

/** The reviewer's GitHub username as this machine knows it, else their git name, or null. */
export async function findReviewer(dir: string, { env = process.env, timeout = TIMEOUT_MS } = {}): Promise<string | null> {
  const names = await Promise.all(SOURCES.map(([command, ...args]) =>
    execFile(command, args, { cwd: dir, env, timeout }).then(({ stdout }) => stdout.trim(), () => '')))
  return names.find(Boolean) ?? null
}
