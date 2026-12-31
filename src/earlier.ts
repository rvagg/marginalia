import { changeTo, compare, fileDiffs, moveRange, type FileDiff, type Hunk } from './code.js'
import { CommandTimeout, run } from './commands.js'
import { readNewVersion, type DiffResult } from './diff.js'
import { isWaiting, type Commit, type Thread } from './threads.js'
import { fileLines, fileRows, findRows, newBlobId, type CommentTarget, type FileRow, type FileRows } from '../ui/expand.js'

// Enough to name the commit a thread went with, without reading all that a pull brings.
const MAX_COMMITS = 200
const MAX_STASHES = 20
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024

/** Where a thread belongs once the diff starts from another commit. */
export interface Place {
  thread: Thread
  /** Its file, by the name it has now. */
  file: string | null
  earlier: Thread['earlier']
  /** How many messages it had when this was decided. */
  messages: number
}

/** How a commit's version of a file differs from the two that a diff was between. */
interface CommittedFile {
  /** From the version that diff started from. */
  sinceOld: Hunk[]
  /** From the version with the changes. */
  sinceEdited: Hunk[]
}

interface Listed {
  /** The end of the second it was made in, which is all that git records, in ms. */
  until: number
  files: string[]
}

type LoggedCommit = Commit & Listed

/**
 * Decide which threads to put away, and which to bring back, when the diff
 * starts from another commit. A thread is put away once what it's about has
 * been committed, and so left the diff:
 * - one on changed lines, when the version the diff starts from has them all;
 * - any other, when its file has left the diff, or nothing is left in it, and
 *   some file was committed just as it was. Not if its file was stashed.
 *
 * It compares content, as a pull, a rebase or another branch also moves the
 * start. A thread waiting for the agent stays, as does one the agent answered
 * after the commit, which the reviewer may not have read. A thread is back
 * while the diff includes its commit.
 */
export async function placeThreads(projectDir: string, threads: Thread[], before: DiffResult, after: DiffResult): Promise<Place[]> {
  if (!threads.length) return []
  const [left, joined, { files: committed, renames }] = await Promise.all([
    readLog(projectDir, after.from, before.from),
    readLog(projectDir, before.from, after.from),
    readChanges(projectDir, before.from, after.from)
  ])
  const [changes, remaining] = [fileDiffs(before.diff), fileDiffs(after.diff)]
  // A diff gives no blobs for a file whose content is the same, under another name or mode.
  const tookFile = changes.some(({ from, to, part }) => committed.has(to) && committed.get(to)?.now === (newBlobId(part) ?? committed.get(from)?.was))
  const isIn = (diff: FileDiff[], file: string | null) => file === null ? diff.length > 0 : changeTo(diff, file) !== undefined
  const follow = (file: string | null) => file === null || isIn(remaining, file) ? file : renames.get(changeTo(changes, file)?.from ?? file) ?? file

  const read = async (commit: string, path: string) => textOrNone(
    run('git', ['cat-file', 'blob', `${commit}:${path}`], { cwd: projectDir, maxBuffer: MAX_OUTPUT_BYTES }).then(({ stdout }) => stdout))
  const readNew = async ({ diff }: DiffResult, { part }: FileDiff) => {
    const id = newBlobId(part)
    return id ? textOrNone(readNewVersion(projectDir, diff, id)) : ''
  }
  const readFile = once(async (change: FileDiff) => {
    const [was, edited] = await Promise.all([read(before.from, change.from), readNew(before, change)])
    return {
      rows: fileRows(change.part, fileLines(edited)),
      in: once(async (commit: string): Promise<CommittedFile> => {
        const now = await read(commit, change.to)
        const [sinceOld, sinceEdited] = await Promise.all([compare(was, now), compare(edited, now)])
        return { sinceOld, sinceEdited }
      })
    }
  })
  const readRemaining = once(async (change: FileDiff) => fileRows(change.part, fileLines(await readNew(after, change))))

  /** Which of a file's commits, newest first, completed the changes that a thread is on, if they are all there. */
  const findCommit = async (thread: Thread, change: FileDiff, commits: LoggedCommit[]): Promise<LoggedCommit | undefined> => {
    if (!thread.anchor || !commits.length) return undefined
    const file = await readFile(change)
    if (!tookLines(thread, file.rows, await file.in(after.from))) return undefined
    let found = commits[0]
    for (const commit of commits) {
      if (!tookLines(thread, file.rows, await file.in(commit.hash))) break
      found = commit
    }
    return found
  }

  let stashes: Promise<Listed[]> | undefined
  const isStashed = async ({ file, messages }: Thread) => file !== null &&
    (await (stashes ??= readStashes(projectDir, Math.min(...threads.map(({ messages }) => messages[0]!.at)), after.from)))
      .some(({ until, files }) => until > messages[0]!.at && files.includes(file))

  /** Whether what a put-away thread is about is in the diff again, when its commit has left the history. */
  const isBack = async (thread: Thread, file: string | null) => {
    if (!isIn(remaining, file)) return false
    if (!left.length) return true
    // Other commits took its place, perhaps without some of its changes.
    const change = file === null ? undefined : changeTo(remaining, file)
    if (!(change ? [change] : remaining).some(({ from }) => committed.has(from))) return false
    const rows = change && await readRemaining(change)
    const lines = rows && findLines(thread, rows)
    // With other lines around them, they can only be told by their text.
    const texts = lines === null ? (thread.code ?? (thread.anchor as CommentTarget['anchor'] | undefined)?.text)?.split('\n') ?? [] : []
    if (lines?.some(isChanged) || rows?.rows.some(row => isChanged(row) && texts.includes(row.text))) return true
    const leftOut = change && !left.some(({ files }) => files.includes(change.from))
    return leftOut || (!lines && !isIn(changes, file))
  }

  /** The commit that a rebase, an amend or the user made in place of one. */
  const findAgain = (commit: Commit, file: string | null, undone: boolean): LoggedCommit | undefined => {
    const onFile = left.filter(({ files }) => file !== null && files.includes(file))
    for (const commits of [onFile, left]) {
      // An amend may change the subject, but keeps the time.
      const again = findSame(commits, commit) ?? (undone ? commits.find(({ at }) => at === commit.at) : undefined)
      if (again) return again
    }
    // The newest on its file, so that the thread is back once any of them is undone.
    // Without a file to go by, only if nothing else changed, or it may be another branch.
    return undone ? onFile[0] ?? (committed.size ? undefined : left[0]) : undefined
  }

  const decide = async (thread: Thread, file: string | null): Promise<Thread['earlier']> => {
    const { earlier } = thread
    if (earlier) {
      const same = left.find(({ hash }) => hash === earlier.hash)
      if (same) return nameOf(same)
      if (!earlier.back) {
        const undone = findSame(joined, earlier)
        if (undone && await isBack(thread, file)) return { ...earlier, back: true }
        const again = findAgain(earlier, file, undone !== undefined)
        return again ? nameOf(again) : earlier
      }
    }
    if (!left.length || isWaiting(thread)) return earlier
    const change = thread.file === null ? undefined : changeTo(changes, thread.file)
    const commits = change ? left.filter(({ files }) => files.includes(change.to)) : []
    const tookAll = tookFile && !isIn(remaining, file) && !await isStashed(thread)
    // A file committed whole, and once, needn't be read.
    const took = change && !(tookAll && commits.length === 1) ? await findCommit(thread, change, commits) : undefined
    const commit = took ?? commits[0] ?? left[0]!
    return (took || tookAll) && thread.messages.at(-1)!.at < commit.until ? nameOf(commit) : earlier
  }
  const places = await Promise.all(threads.map(async thread => {
    const { file: sent, earlier: was, messages: { length }, commit, keptAt } = thread
    const file = follow(sent)
    // A line of another version of the file is read by the name it had there.
    const place = { thread, messages: length, file: commit || keptAt ? sent : file, earlier: await decide(thread, file) }
    return place.earlier !== was || place.file !== sent ? [place] : []
  }))
  return places.flat()
}

/** The rows that a thread's line or range is on, or null when any of them changed. */
function findLines({ side, anchor, start, code, commit, keptAt }: Thread, rows: FileRows): FileRow[] | null {
  // A line of another version of the file has no place in the diff.
  return !anchor || commit || keptAt ? null : findRows({ side, anchor, start, code } as CommentTarget, rows)
}

function isChanged({ left, right }: FileRow): boolean {
  return left === null || right === null
}

/** Whether the lines that a thread is on were changes, and all of them have been committed. */
function tookLines(thread: Thread, rows: FileRows, { sinceOld, sinceEdited }: CommittedFile): boolean {
  const lines = findLines(thread, rows) ?? []
  return lines.some(isChanged) && lines.every(({ left, right }) => {
    if (right === null) return sinceOld.some(({ oldStart, oldCount }) => isWithin(left!, oldStart, oldCount))
    // Unchanged lines too: of several alike, git may take one of those for the line that's missing.
    if (sinceEdited.some(({ oldStart, oldCount }) => isWithin(right, oldStart, oldCount))) return false
    // An added line has to be new there as well, or it's the old copy of one that was moved.
    const [now] = moveRange([right, right], sinceEdited)!
    return left !== null || sinceOld.some(({ newStart, newCount }) => isWithin(now, newStart, newCount))
  })
}

function isWithin(line: number, start: number, count: number): boolean {
  return start <= line && line < start + count
}

/** The commits in the history of one commit and not of another, newest first. An empty tree has no history. */
async function readLog(projectDir: string, of: string, notOf: string): Promise<LoggedCommit[]> {
  const commits = await readList(projectDir, ['log', `--max-count=${MAX_COMMITS}`], '%H%x09%at%x09%s', of, `^${notOf}`)
  return commits.map(({ fields: [hash = '', at, ...subject], ...commit }) => ({ ...commit, hash, subject: subject.join('\t'), at: Number(at) }))
}

/** What was stashed since a time in ms, by the names that files had then and those they have in a commit. */
async function readStashes(projectDir: string, since: number, commit: string): Promise<Listed[]> {
  const stashes = await readList(projectDir, ['stash', 'list', `--max-count=${MAX_STASHES}`], '%P')
  return Promise.all(stashes.filter(({ until }) => until > since).map(async ({ fields: [parents = ''], until, files }) => {
    // A stash keeps untracked files in a commit of their own, its third parent.
    const [from = '', , untracked] = parents.split(' ')
    const [{ renames }, added] = await Promise.all([
      readChanges(projectDir, from, commit),
      untracked ? run('git', ['ls-tree', '-r', '-z', '--name-only', '--full-tree', untracked], { cwd: projectDir, maxBuffer: MAX_OUTPUT_BYTES }) : { stdout: '' }
    ])
    return { until, files: [...files, ...files.map(file => renames.get(file) ?? file), ...added.stdout.split('\0')] }
  }))
}

/** Read commits from a git command that lists them, with the files each one changed. */
async function readList(projectDir: string, command: string[], format: string, ...revisions: string[]): Promise<(Listed & { fields: string[] })[]> {
  const { stdout } = await run('git', [
    ...command, '-z', '--name-only', '--no-renames', '--no-show-signature', `--format=%x01%ct%x09${format}`, ...revisions
  ], { cwd: projectDir, maxBuffer: MAX_OUTPUT_BYTES })
  return stdout.split('\x01').slice(1).map(entry => {
    const [head = '', ...files] = entry.split('\0')
    const [made, ...fields] = head.split('\t')
    return { fields, until: (Number(made) + 1) * 1000, files: files.map(file => file.replace(/^\n/, '')) }
  })
}

/** The files that differ between two commits, with the ID of each one's blob in both, and the new names of any renamed. */
async function readChanges(projectDir: string, from: string, to: string): Promise<{ files: Map<string, { was?: string, now?: string }>, renames: Map<string, string> }> {
  const { stdout } = await run('git', ['diff-tree', '-r', '-z', '-M', from, to], { cwd: projectDir, maxBuffer: MAX_OUTPUT_BYTES })
  const [files, renames] = [new Map<string, { was?: string, now?: string }>(), new Map<string, string>()]
  // `:mode mode blob blob status`, then the path, or for a rename the old path and the new.
  for (const [, was, now, old, path = ''] of stdout.matchAll(/:\d+ \d+ (\w+) (\w+) (?:R\d+\0([^\0]+)|\w+)\0([^\0]+)\0/g)) {
    files.set(path, old ? { now } : { was, now })
    if (old) {
      files.set(old, { was })
      renames.set(old, path)
    }
  }
  return { files, renames }
}

/** A commit in a list, by its hash or as a rebase made it anew. */
function findSame(commits: LoggedCommit[], { hash, at, subject }: Commit): LoggedCommit | undefined {
  return commits.find(commit => commit.hash === hash) ?? commits.find(commit => commit.at === at && commit.subject === subject)
}

function nameOf({ hash, subject, at }: Commit): Commit {
  return { hash, subject, at }
}

/** A version of a file, or no text when there is none to read. */
async function textOrNone(text: Promise<string>): Promise<string> {
  return text.catch((err: Error) => {
    if (err instanceof CommandTimeout) throw err
    return ''
  })
}

/** Read each file only once, however many threads it has. */
function once<K, V>(read: (key: K) => Promise<V>): (key: K) => Promise<V> {
  const results = new Map<K, Promise<V>>()
  return key => {
    const result = results.get(key) ?? read(key)
    results.set(key, result)
    return result
  }
}
