import { changeTo, compare, fileDiffs, moveRange, type FileDiff, type Hunk } from './code.js'
import { CommandTimeout, run } from './commands.js'
import { readNewVersion, type DiffResult } from './diff.js'
import { isWaiting, type Commit, type Thread } from './threads.js'
import { fileLines, fileRows, findRows, newBlobId, type CommentTarget, type FileRows } from '../ui/expand.js'

// Enough to name the commit a thread went with, without reading all that a pull brings.
const MAX_COMMITS = 200
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024

/** Where a thread belongs once the diff starts from another commit. */
export interface Place {
  thread: Thread
  earlier: Thread['earlier']
  /** How many messages it had when this was decided. */
  messages: number
}

/** A file in the diff as it was, and how the version since committed differs. */
interface CommittedFile {
  rows: FileRows
  /** From the version that diff started from. */
  sinceOld: Hunk[]
  /** From the version with the changes. */
  sinceEdited: Hunk[]
}

interface LoggedCommit extends Commit {
  /** The end of the second it was made in, which is all that git records, in ms. */
  until: number
  files: string[]
}

/**
 * Decide which threads to put away, and which to bring back, when the diff
 * starts from another commit. A thread is put away once what it's about has
 * been committed, and so left the diff:
 * - one on changed lines, when the version the diff starts from has them all;
 * - any other, when its file has left the diff, or nothing is left in it, and
 *   some file was committed just as it was.
 *
 * It compares content, as a pull, a rebase or another branch also moves the
 * start, and may find the changes stashed. A thread waiting for the agent
 * stays, as does one the agent answered after the commit, which the reviewer
 * may not have read. A thread is back while the diff includes its commit.
 */
export async function placeThreads(projectDir: string, threads: Thread[], before: DiffResult, after: DiffResult): Promise<Place[]> {
  if (!threads.length) return []
  const [left, joined, committed] = await Promise.all([
    readLog(projectDir, after.from, before.from),
    readLog(projectDir, before.from, after.from),
    readChanges(projectDir, before.from, after.from)
  ])
  const [changes, remaining] = [fileDiffs(before.diff), fileDiffs(after.diff)]
  // A diff gives no blobs for a file whose content is the same, under another name or mode.
  const tookFile = changes.some(({ from, to, part }) => committed.has(to) && committed.get(to)?.now === (newBlobId(part) ?? committed.get(from)?.was))
  const inDiff = ({ file }: Thread) => file === null ? remaining.length > 0 : changeTo(remaining, file) !== undefined

  const read = async (commit: string, path: string) => textOrNone(
    run('git', ['cat-file', 'blob', `${commit}:${path}`], { cwd: projectDir, maxBuffer: MAX_OUTPUT_BYTES }).then(({ stdout }) => stdout))
  const readFile = once(async ({ from, to, part }: FileDiff): Promise<CommittedFile> => {
    const id = newBlobId(part)
    const [was, edited, now] = await Promise.all([
      read(before.from, from), id ? textOrNone(readNewVersion(projectDir, before.diff, id)) : '', read(after.from, to)
    ])
    const [sinceOld, sinceEdited] = await Promise.all([compare(was, now), compare(edited, now)])
    return { rows: fileRows(part, fileLines(edited)), sinceOld, sinceEdited }
  })

  const place = async (thread: Thread): Promise<Thread['earlier']> => {
    const { earlier } = thread
    if (earlier) {
      // An amend may change the subject, but it's the only commit then replaced.
      const amended = joined.some(({ hash }) => hash === earlier.hash) && left.find(({ at }) => at === earlier.at)
      const again = findSame(left, earlier) || amended
      if (again) return nameOf(again)
      if (!earlier.back) return !left.length && findSame(joined, earlier) && inDiff(thread) ? { ...earlier, back: true } : earlier
    }
    if (!left.length || isWaiting(thread)) return earlier
    const change = thread.file === null ? undefined : changeTo(changes, thread.file)
    const commit = left.find(({ files }) => change && files.includes(change.to)) ?? left[0]!
    if (thread.messages.at(-1)!.at >= commit.until) return earlier
    const gone = (tookFile && !inDiff(thread)) ||
      (change && committed.has(change.to) && tookLines(thread, await readFile(change)))
    return gone ? nameOf(commit) : earlier
  }
  const places = await Promise.all(threads.map(async thread =>
    ({ thread, messages: thread.messages.length, was: thread.earlier, earlier: await place(thread) })))
  return places.filter(({ was, earlier }) => earlier !== was)
}

/** Whether the lines that a thread is on were changes, and all of them have been committed. */
function tookLines({ side, anchor, start, code, commit, keptAt }: Thread, { rows, sinceOld, sinceEdited }: CommittedFile): boolean {
  // A line of another version of the file has no place in the diff.
  if (!anchor || commit || keptAt) return false
  const lines = findRows({ side, anchor, start, code } as CommentTarget, rows) ?? []
  return lines.some(({ left, right }) => left === null || right === null) && lines.every(({ left, right }) => {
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
  const { stdout } = await run('git', [
    'log', '-z', `--max-count=${MAX_COMMITS}`, '--name-only', '--no-show-signature', '--format=%x01%H%x09%at%x09%ct%x09%s', of, `^${notOf}`
  ], { cwd: projectDir, maxBuffer: MAX_OUTPUT_BYTES })
  return stdout.split('\x01').slice(1).map(entry => {
    const [head = '', ...files] = entry.split('\0')
    const [hash = '', at, made, ...subject] = head.split('\t')
    return { hash, subject: subject.join('\t'), at: Number(at), until: (Number(made) + 1) * 1000, files: files.map(file => file.replace(/^\n/, '')) }
  })
}

/** The files that differ between two commits, with the ID of each one's blob in both. */
async function readChanges(projectDir: string, from: string, to: string): Promise<Map<string, { was: string, now: string }>> {
  const { stdout } = await run('git', ['diff-tree', '-r', '-z', '--no-renames', from, to], { cwd: projectDir, maxBuffer: MAX_OUTPUT_BYTES })
  // `:mode mode blob blob status`, then the path.
  return new Map([...stdout.matchAll(/([^\0]+)\0([^\0]+)\0/g)].map(([, change = '', path = '']) => {
    const [, , was = '', now = ''] = change.split(' ')
    return [path, { was, now }]
  }))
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
