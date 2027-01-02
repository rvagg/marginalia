import { copyFile, stat, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { CommandTimeout, run, withTempDir, type RunOptions } from './commands.js'

// Past this a browser can't usefully render the diff anyway.
export const MAX_DIFF_BYTES = 10 * 1024 * 1024
// For each git command, so that a filter which never ends can't stop the diff for good.
const DIFF_TIMEOUT_MS = 2 * 60 * 1000

// The page relies on these, whatever the user's git config says. A hunk with
// less than GitHub's context below its last change ends the file, for
// ui/expand.js; ui/file-paths.js reads renames and prefixed paths.
const FORMAT_ARGS = ['--unified=3', '--inter-hunk-context=0', '--find-renames', '--src-prefix=a/', '--dst-prefix=b/']

// Not the same in every repository: it depends on the hash that one uses.
async function getEmptyTreeHash(opts: RunOptions): Promise<string> {
  const { stdout } = await run('git', ['hash-object', '-t', 'tree', '/dev/null'], opts)
  return stdout.trim()
}

export interface DiffResult {
  diff: string
  /** The commit, or empty tree, the diff starts from. */
  from: string
}

/** A diff, and the ID of a git tree with every file as it was then. Git may have deleted the tree since, or been unable to write it. */
export interface WorkingDiff extends DiffResult {
  tree?: string | undefined
}

/**
 * Diff the working tree, untracked files included, against a base commit.
 * Without `base` the diff starts at HEAD, or the empty tree before the first
 * commit. With `base` it starts at the merge-base of `base` and HEAD, as a
 * GitHub pull request does, so a commit on the current branch is used as is.
 * Rejects when `base` doesn't name a commit or shares no history with HEAD,
 * or when the diff exceeds MAX_DIFF_BYTES. Given the `last` diff, its tree isn't
 * written again when nothing has changed.
 */
export async function getCurrentDiff(projectDir: string, base?: string, last?: WorkingDiff, timeout = DIFF_TIMEOUT_MS): Promise<WorkingDiff> {
  const opts = { cwd: projectDir, maxBuffer: MAX_DIFF_BYTES, timeout }
  const from = base === undefined ? await defaultBase(opts) : await mergeBase(base, opts)

  // Stage everything (including untracked, respecting .gitignore) into
  // a temporary copy of the real index, diff that against the base, then
  // discard it. Seeding from the real index keeps entries that `add --all`
  // can't recreate from the working tree: tracked files matched by ignore
  // rules, uninitialised submodules and skip-worktree paths. Each call gets
  // its own index so a slow or externally-triggered diff cannot contend
  // with another run.
  return withTempDir(async (tmpDir) => {
    const tmpIndex = join(tmpDir, 'index')
    const tmpOpts = { ...opts, env: { GIT_INDEX_FILE: tmpIndex } }
    await seedIndex(tmpIndex, opts)
    // A split index would write its shared part into the real git dir.
    await run('git', ['-c', 'core.splitIndex=false', 'add', '--all'], tmpOpts)
    try {
      const { stdout } = await run('git', ['diff', '--cached', '--full-index', ...FORMAT_ARGS, from], tmpOpts)
      if (last?.tree && last.diff === stdout && last.from === from) return { diff: stdout, from, tree: last.tree }
      // Its objects are left for git to clean up, as are the blobs from staging the files.
      const tree = await run('git', ['-c', 'core.splitIndex=false', 'write-tree', '--missing-ok'], tmpOpts).then(({ stdout }) => stdout.trim(), (err: Error) => {
        if (err instanceof CommandTimeout) throw err
        return undefined
      })
      return { diff: stdout, from, tree }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        throw new Error(`the diff is larger than ${MAX_DIFF_BYTES / 1024 / 1024} MB; review against a closer base`)
      }
      throw err
    }
  })
}

/**
 * The text of a file's new version, by the blob ID its `index` line in `diff`
 * names, so it is the content the diff was made from whatever has been edited
 * since. The blob is there to read because staging the working tree wrote it.
 * Rejects an ID the diff doesn't name, one that isn't a file's, such as a
 * submodule's commit, and a file over MAX_DIFF_BYTES.
 */
export async function readNewVersion(projectDir: string, diff: string, blobId: string): Promise<string> {
  // Matched from a newline, as `^` would also match after a carriage return in a file's content.
  if (!/^[0-9a-f]{40,64}$/.test(blobId) || !new RegExp(`\\nindex [0-9a-f]+\\.\\.${blobId}[ \\n]`).test(diff)) {
    throw new Error(`the diff has no new version ${blobId}`)
  }
  const { stdout } = await run('git', ['cat-file', 'blob', blobId], { cwd: projectDir, maxBuffer: MAX_DIFF_BYTES })
  return stdout
}

/** The top of the repository, where the paths in its diff start. */
export async function repositoryRoot(dir: string): Promise<string> {
  const { stdout } = await run('git', ['rev-parse', '--show-toplevel'], { cwd: dir })
  return stdout.replace(/\n$/, '')
}

/** The branch that's checked out, with or without commits, or null if HEAD is detached. */
export async function currentBranch(projectDir: string): Promise<string | null> {
  try {
    const { stdout } = await run('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: projectDir, timeout: DIFF_TIMEOUT_MS })
    return stdout.trim()
  } catch (err) {
    if (err instanceof CommandTimeout) throw err
    return null
  }
}

async function defaultBase(opts: RunOptions): Promise<string> {
  try {
    const { stdout } = await run('git', ['rev-parse', 'HEAD'], opts)
    return stdout.trim()
  } catch (err) {
    if (err instanceof CommandTimeout) throw err
    return getEmptyTreeHash(opts)
  }
}

async function mergeBase(base: string, opts: RunOptions): Promise<string> {
  let commit: string
  try {
    const { stdout } = await run(
      'git', ['rev-parse', '--verify', '--quiet', '--end-of-options', `${base}^{commit}`], opts)
    commit = stdout.trim()
  } catch (err) {
    if (err instanceof CommandTimeout) throw err
    throw new Error(`base "${base}" is not a commit`)
  }
  try {
    const { stdout } = await run('git', ['merge-base', commit, 'HEAD'], opts)
    return stdout.trim()
  } catch (err) {
    if (err instanceof CommandTimeout) throw err
    throw new Error(`base "${base}" shares no history with HEAD`)
  }
}

async function seedIndex(tmpIndex: string, opts: RunOptions): Promise<void> {
  const { stdout } = await run(
    'git', ['rev-parse', '--path-format=absolute', '--git-path', 'index'], opts)
  try {
    const index = stdout.trim()
    // Taken before the copy, so a write in between leaves the copy's time early, which is safe.
    const { atime, mtime } = await stat(index)
    await copyFile(index, tmpIndex)
    // Git rereads files as new as the index, whose edits their times can't show. A fresh time would hide them.
    await utimes(tmpIndex, atime, mtime)
  } catch (err) {
    // A repository without an index yet starts from an empty one.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
}
