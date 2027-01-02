import { access, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { CommandTimeout, newQueue, run } from './commands.js'
import { MAX_DIFF_BYTES } from './diff.js'
import type { Review } from './review.js'
import { fromHome } from './session.js'

const LOOK_MS = 2000
// Counting is only a help in choosing one, so the reviewer doesn't wait on a slow disk for it.
const COUNT_TIMEOUT_MS = 2000
const COUNTS_AT_ONCE = 4

/** A checkout of a repository: the main one, or one that `git worktree add` made. */
export interface Worktree {
  dir: string
  /** The folder as its user would write it. */
  path: string
  /** The branch that's checked out, or null if there's none. */
  branch: string | null
  /** The git directory it shares with the repository's other worktrees. */
  gitDir: string
}

/** The git directory that a folder shares with the other worktrees of its repository, or null if it has none. */
export async function sharedGitDir(dir: string): Promise<string | null> {
  const stdout = await ask(['rev-parse', '--git-common-dir'], dir)
  return stdout === null ? null : realpath(resolve(dir, stdout.replace(/\n$/, '')))
}

/** Whether a worktree is still that, and not what's left of it or another project in its place. */
export async function isStillThere({ dir, gitDir }: Worktree): Promise<boolean> {
  const root = await ask(['rev-parse', '--show-toplevel'], dir)
  return root?.replace(/\n$/, '') === dir && await sharedGitDir(dir) === gitDir
}

/** Every worktree that shares this git directory, but for those deleted without telling git. */
export async function findWorktrees(gitDir: string): Promise<Worktree[]> {
  const stdout = await ask(['--git-dir', gitDir, 'worktree', 'list', '--porcelain'], gitDir)
  if (stdout === null) return []
  // A bare repository is listed too, and has no files to compare.
  const listed = stdout.split('\n\n').filter(entry => !/^bare$/m.test(entry)).map(entry => ({
    dir: /^worktree (.+)$/m.exec(entry)?.[1] ?? '',
    branch: /^branch refs\/heads\/(.+)$/m.exec(entry)?.[1] ?? null
  }))
  const there = await Promise.all(listed.map(({ dir }) => access(join(dir, '.git')).then(() => dir !== '', () => false)))
  return listed.filter((_, i) => there[i]).map(({ dir, branch }) => ({ dir, path: fromHome(dir), branch, gitDir }))
}

/** What git prints, or null if it fails, as in a folder that has gone. */
async function ask(args: string[], cwd: string): Promise<string | null> {
  try {
    return (await run('git', args, { cwd })).stdout
  } catch (err) {
    if (err instanceof CommandTimeout) throw err
    return null
  }
}

/** How many files have uncommitted changes in each worktree, new ones included, by its folder. Null for one that has gone, or takes too long. */
export async function countChanges(worktrees: Worktree[]): Promise<Record<string, number | null>> {
  const inTurn = newQueue(COUNTS_AT_ONCE)
  const counts = await Promise.all(worktrees.map(async worktree => [worktree.dir, await inTurn(() => countIn(worktree).catch(() => null))] as const))
  return Object.fromEntries(counts)
}

async function countIn(worktree: Worktree): Promise<number | null> {
  if (!await isStillThere(worktree)) return null
  // Without the option, git may write the index to speed up the next status.
  const { stdout } = await run('git', ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all'],
    { cwd: worktree.dir, maxBuffer: MAX_DIFF_BYTES, timeout: COUNT_TIMEOUT_MS })
  // A file that was only taken out of the index is listed as deleted, and again as new.
  return new Set(stdout.split('\n').filter(Boolean).map(line => line.slice('XY '.length))).size
}

/** Keep a review's list of worktrees up to date while a page is open. Returns what stops that. */
export function watchWorktrees(review: Pick<Review, 'diffs' | 'hasPage' | 'setWorktrees'>, everyMs = LOOK_MS): () => void {
  let stopped = false
  let timer: NodeJS.Timeout | undefined
  // By open folder. Asked only once, as the folder may be deleted and its path used for something else.
  const gitDirs = new Map<string, string>()
  async function look(): Promise<void> {
    try {
      for (const dir of review.diffs.keys()) {
        const gitDir = gitDirs.get(dir) ?? await sharedGitDir(dir)
        if (gitDir !== null) gitDirs.set(dir, gitDir)
      }
      const found: Worktree[] = []
      for (const gitDir of new Set(gitDirs.values())) found.push(...await findWorktrees(gitDir))
      // Two repositories list the same folder if one wasn't told that its worktree there was deleted.
      const isListedOnce = ({ dir }: Worktree) => found.filter(other => other.dir === dir).length === 1
      const there = await Promise.all(found.map(async worktree => isListedOnce(worktree) || await isStillThere(worktree)))
      if (!stopped) review.setWorktrees(found.filter((_, i) => there[i]))
    } catch {
      // Git took too long, so the list stays as it was until the next look.
    }
    wait()
  }
  function wait(): void {
    if (stopped) return
    timer = setTimeout(() => { if (review.hasPage()) void look(); else wait() }, everyMs)
  }
  void look()
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
