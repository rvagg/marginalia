import { run, type RunOptions } from './commands.js'

// The review waits for this, so a command that hangs mustn't hold it up.
const TIMEOUT_MS = 2000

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
    run(command, args, { cwd: dir, env, timeout }).then(({ stdout }) => stdout.trim(), err => {
      // For a name that isn't set, git says nothing and gh says this. Both exit with 1 for some failures too.
      const isUnset = err.code === 1 && /^(could not find key .*)?$/.test(err.stderr.trim())
      // Not everyone has gh.
      if (!isUnset && err.code !== 'ENOENT') process.stderr.write(`marginalia: couldn't look up the reviewer's name: ${err.message.trim()}\n`)
      return ''
    })))
  return names.find(Boolean) ?? null
}
