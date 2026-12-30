import { run, type RunOptions } from './commands.js'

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
export async function findReviewer(dir: string, { env, timeout = TIMEOUT_MS }: Pick<RunOptions, 'env' | 'timeout'> = {}): Promise<string | null> {
  const names = await Promise.all(SOURCES.map(([command, ...args]) =>
    run(command, args, { cwd: dir, env, timeout }).then(({ stdout }) => stdout.trim(), () => '')))
  return names.find(Boolean) ?? null
}
