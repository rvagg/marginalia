import { changeTo, fileDiffs, type FileDiff } from './code.js'
import { CommandTimeout, run } from './commands.js'
import { readNewVersion, type DiffResult } from './diff.js'
import { isWaiting, type Commit, type Thread } from './threads.js'
import { createAnchor } from '../ui/anchor.js'
import { fileLines, fileRows, findRows, newBlobId, textOf, type CommentTarget, type FileRow, type FileRows } from '../ui/expand.js'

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

interface LoggedCommit extends Commit {
  /** The end of the second it was made in, which is all that git records, in ms. */
  until: number
  files: string[]
}

/**
 * Decide which threads to put away, and which to bring back, when the diff
 * starts from another commit. A thread is put away once what it's about has
 * been committed, and so left the diff:
 * - one on changed lines, when the version the diff starts from has them;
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
  const tookFile = changes.some(({ to, part }) => committed.has(to) && committed.get(to) === newBlobId(part))
  const inDiff = ({ file }: Thread) => file === null ? remaining.length > 0 : changeTo(remaining, file) !== undefined

  const oldRows = once(async ({ part }: FileDiff) => {
    const id = newBlobId(part)
    return fileRows(part, fileLines(id ? await textOrNone(readNewVersion(projectDir, before.diff, id)) : ''))
  })
  const startRows = once(async ({ to }: FileDiff) => {
    const blob = run('git', ['cat-file', 'blob', `${after.from}:${to}`], { cwd: projectDir, maxBuffer: MAX_OUTPUT_BYTES })
    return fileRows(null, fileLines(await textOrNone(blob.then(({ stdout }) => stdout))))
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
      (change && committed.has(change.to) && await hasChanges(thread, await oldRows(change), () => startRows(change)))
    return gone ? nameOf(commit) : earlier
  }
  const places = await Promise.all(threads.map(async thread =>
    ({ thread, messages: thread.messages.length, was: thread.earlier, earlier: await place(thread) })))
  return places.filter(({ was, earlier }) => earlier !== was)
}

/** Whether a file has the changes that a thread is on, found among the rows of the diff they were in. */
async function hasChanges({ side, anchor, start, code, commit, keptAt }: Thread, rows: FileRows, read: () => Promise<FileRows>): Promise<boolean> {
  // A line of another version of the file has no place in the diff.
  if (!anchor || commit || keptAt) return false
  const lines = findRows({ side, anchor, start, code } as CommentTarget, rows) ?? []
  const [old, now] = [lines.filter(({ left }) => left !== null), lines.filter(({ right }) => right !== null)]
  const [deletes, adds] = [now.length < lines.length, old.length < lines.length]
  if (!deletes && !adds) return false
  const file = await read()
  // Both, as unchanged lines around a deletion are there whether or not it's made.
  return (!now.length || hasBlock(file, rows, now, 'right')) && !(deletes && hasBlock(file, rows, old, 'left'))
}

/** Whether a file has the lines that some rows show on one side, together and in the same place. */
function hasBlock(file: FileRows, rows: FileRows, block: FileRow[], side: 'left' | 'right'): boolean {
  const point = (row: FileRow) => ({ side, anchor: createAnchor(rows[side], row[side]!)! })
  return findRows({ ...point(block.at(-1)!), start: point(block[0]!), code: textOf(block) }, file) !== null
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

/** The files that differ between two commits, each with the ID of its blob in the second. */
async function readChanges(projectDir: string, from: string, to: string): Promise<Map<string, string>> {
  const { stdout } = await run('git', ['diff-tree', '-r', '-z', '--no-renames', from, to], { cwd: projectDir, maxBuffer: MAX_OUTPUT_BYTES })
  // `:mode mode blob blob status`, then the path.
  return new Map([...stdout.matchAll(/([^\0]+)\0([^\0]+)\0/g)].map(([, change = '', path = '']) => [path, change.split(' ')[3] ?? '']))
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
