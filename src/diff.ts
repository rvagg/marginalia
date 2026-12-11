import { execFile as execFileCb } from 'node:child_process'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'

const execFile = promisify(execFileCb)

// Past this a browser can't usefully render the diff anyway.
export const MAX_DIFF_BYTES = 10 * 1024 * 1024

let emptyTreeHash: string | null = null

async function getEmptyTreeHash(opts: { cwd: string }): Promise<string> {
  if (!emptyTreeHash) {
    const { stdout } = await execFile('git', ['hash-object', '-t', 'tree', '/dev/null'], opts)
    emptyTreeHash = stdout.trim()
  }
  return emptyTreeHash
}

export interface DiffResult {
  diff: string
  /** The commit, or empty tree, the diff starts from. */
  from: string
}

/**
 * Diff the working tree, untracked files included, against a base commit.
 * Without `base` the diff starts at HEAD, or the empty tree before the first
 * commit. With `base` it starts at the merge-base of `base` and HEAD, as a
 * GitHub pull request does, so a commit on the current branch is used as is.
 * Rejects when `base` doesn't name a commit or shares no history with HEAD,
 * or when the diff exceeds MAX_DIFF_BYTES.
 */
export async function getCurrentDiff(projectDir: string, base?: string): Promise<DiffResult> {
  const opts = { cwd: projectDir, maxBuffer: MAX_DIFF_BYTES }
  const from = base === undefined ? await defaultBase(opts) : await mergeBase(base, opts)

  // Stage everything (including untracked, respecting .gitignore) into
  // a temporary copy of the real index, diff that against the base, then
  // discard it. Seeding from the real index keeps entries that `add --all`
  // can't recreate from the working tree: tracked files matched by ignore
  // rules, uninitialised submodules and skip-worktree paths. Each call gets
  // its own index so a slow or externally-triggered diff cannot contend
  // with another run.
  const tmpDir = await mkdtemp(join(tmpdir(), 'marginalia-'))
  const tmpIndex = join(tmpDir, 'index')
  const envWithIndex = { ...process.env, GIT_INDEX_FILE: tmpIndex }
  const tmpOpts = { ...opts, env: envWithIndex }

  try {
    await seedIndex(tmpIndex, opts)
    // A split index would write its shared part into the real git dir.
    await execFile('git', ['-c', 'core.splitIndex=false', 'add', '--all'], tmpOpts)
    try {
      const { stdout } = await execFile('git', ['diff', '--cached', from], tmpOpts)
      return { diff: stdout, from }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        throw new Error(`the diff is larger than ${MAX_DIFF_BYTES / 1024 / 1024} MB; review against a closer base`)
      }
      throw err
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
}

async function defaultBase(opts: { cwd: string }): Promise<string> {
  try {
    const { stdout } = await execFile('git', ['rev-parse', 'HEAD'], opts)
    return stdout.trim()
  } catch {
    return getEmptyTreeHash(opts)
  }
}

async function mergeBase(base: string, opts: { cwd: string }): Promise<string> {
  let commit: string
  try {
    const { stdout } = await execFile(
      'git', ['rev-parse', '--verify', '--quiet', '--end-of-options', `${base}^{commit}`], opts)
    commit = stdout.trim()
  } catch {
    throw new Error(`base "${base}" is not a commit`)
  }
  try {
    const { stdout } = await execFile('git', ['merge-base', commit, 'HEAD'], opts)
    return stdout.trim()
  } catch {
    throw new Error(`base "${base}" shares no history with HEAD`)
  }
}

async function seedIndex(tmpIndex: string, opts: { cwd: string }): Promise<void> {
  const { stdout } = await execFile(
    'git', ['rev-parse', '--path-format=absolute', '--git-path', 'index'], opts)
  try {
    await copyFile(stdout.trim(), tmpIndex)
  } catch (err) {
    // A repository without an index yet starts from an empty one.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
}
