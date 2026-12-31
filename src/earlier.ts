import { changeTo, compare, fileDiffs, moveRange, type FileDiff, type Hunk } from './code.js'
import { CommandTimeout, run } from './commands.js'
import { diffCommit, readNewVersion, type DiffResult } from './diff.js'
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

/** What a commit did to a file. */
interface FileChange {
  was?: string
  /** The ID of its blob, all zeros once it's deleted. */
  now?: string
  mode?: string
  /** The other name of one that was renamed. */
  from?: string
  to?: string
}

type FileChanges = Map<string, FileChange>

interface Listed {
  /** When it was made, in ms. Git records only the second, so this is the start of it. */
  made: number
  files: FileChanges
}

type LoggedCommit = Commit & Listed

/** A commit that changed a file, and the name that the file has there. */
interface Step extends FileChange {
  commit: LoggedCommit
  file: string
}

/** Some lines of a file's changes, or all of its changes when there are no lines. */
interface Part {
  change: FileDiff
  lines?: FileRow[]
}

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
  // The commits that the new start's history has and the old one's hasn't, and the reverse.
  const [added, undone] = await Promise.all([
    readLog(projectDir, after.from, before.from),
    readLog(projectDir, before.from, after.from)
  ])
  const changes = await Changes.read(projectDir, before, after.from, added)
  const remaining = fileDiffs(after.diff)
  const isLeft = (file: string | null) => file === null ? remaining.length > 0 : changeTo(remaining, file) !== undefined

  let stashes: Promise<Listed[]> | undefined
  const isStashed = async ({ file, messages }: Thread) => file !== null &&
    (await (stashes ??= readStashes(projectDir, Math.min(...threads.map(({ messages }) => messages[0]!.at)), after.from)))
      .some(({ made, files }) => made + 1000 > messages[0]!.at && files.has(file))

  const readUndone = once(async (hash: string) => Changes.read(projectDir, await diffCommit(projectDir, hash, after.from), after.from, added))

  /** The commit that a put-away thread is under when its own has left the history, or its own if what it's about is in the diff again. */
  const findAgain = async (thread: Thread, earlier: Commit, file: string | null): Promise<Thread['earlier']> => {
    const back = { ...earlier, back: true as const }
    const was = findSame(undone, earlier)
    if (was && !added.length) return isLeft(file) ? back : earlier
    // An amend may change the subject, but keeps the time.
    const again = findSame(added, earlier) ?? (was && added.find(({ at }) => at === earlier.at))
    if (!was && !again) return earlier

    const { hash } = was ?? earlier
    const lost = await readUndone(hash)
    const parts = await lost.partsOf(thread, thread.file && nameIn(undone, changes.nameBefore(thread.file), hash))
    let found: (LoggedCommit | undefined)[] = []
    // First as of the likeliest, as a commit after it may have changed the same lines again.
    for (const last of again ? [again, added[0]] : [added[0]]) {
      found = await Promise.all(parts.map(part => lost.findCommit(part, last)))
      if (found.every(Boolean)) break
    }
    if (parts.some(({ change }, i) => !found[i] && isLeft(lost.nameOf(change)))) return back
    const last = added.find(commit => found.includes(commit)) ?? again
    return last ? nameOf(last) : earlier
  }

  const decide = async (thread: Thread, file: string | null): Promise<Thread['earlier']> => {
    const { earlier } = thread
    if (earlier) {
      const same = added.find(({ hash }) => hash === earlier.hash)
      if (same) return nameOf(same)
      if (!earlier.back) return findAgain(thread, earlier, file)
    }
    if (!added.length || isWaiting(thread)) return earlier
    const change = thread.file === null ? undefined : changeTo(changes.files, thread.file)
    const commits = change ? changes.stepsOf(change).map(({ commit }) => commit) : []
    const tookAll = changes.tookFile && !isLeft(file) && !await isStashed(thread)
    // A file committed whole, and once, needn't be read.
    const part = change && !(tookAll && commits.length === 1) ? await changes.partOf(thread, change) : undefined
    const took = part?.lines && await changes.findCommit(part)
    const commit = took ?? commits[0] ?? added[0]!
    return (took || tookAll) && thread.messages.at(-1)!.at < commit.made ? nameOf(commit) : earlier
  }
  const places = await Promise.all(threads.map(async thread => {
    const { file: sent, earlier: was, messages: { length }, commit, keptAt } = thread
    const file = sent !== null && !isLeft(sent) ? changes.follow(sent) : sent
    // A line of another version of the file is read by the name it had there.
    const place = { thread, messages: length, file: commit || keptAt ? sent : file, earlier: await decide(thread, file) }
    return place.earlier !== was || place.file !== sent ? [place] : []
  }))
  return places.flat()
}

/** The changes in a diff, and what later commits have of them. */
class Changes {
  readonly files: FileDiff[]
  /** Whether some file was committed just as it was. */
  readonly tookFile: boolean
  #projectDir: string
  #diff: DiffResult
  /** What's different between the diff's start and the last of the commits. */
  #committed: FileChanges
  /** Newest first. */
  #commits: LoggedCommit[]

  private constructor(projectDir: string, diff: DiffResult, committed: FileChanges, commits: LoggedCommit[]) {
    this.files = fileDiffs(diff.diff)
    this.#projectDir = projectDir
    this.#diff = diff
    this.#committed = committed
    this.#commits = commits
    this.tookFile = this.files.some(change => {
      const { now } = committed.get(this.nameOf(change)) ?? {}
      // A diff gives no blobs for a file whose content is the same, under another name or mode.
      return now !== undefined && now === (newBlobId(change.part) ?? committed.get(change.from)?.was)
    })
  }

  static async read(projectDir: string, diff: DiffResult, to: string, commits: LoggedCommit[]): Promise<Changes> {
    return new Changes(projectDir, diff, await readChanges(projectDir, diff.from, to), commits)
  }

  /** The name that a changed file has in the last commit. */
  nameOf({ from, to }: FileDiff): string {
    return this.#committed.get(from)?.to ?? (this.#committed.has(to) ? to : from)
  }

  /** The name that a file has where the diff starts. */
  nameBefore(file: string): string {
    return changeTo(this.files, file)?.from ?? file
  }

  /** The name that a file has in the last commit, or as it was if that didn't rename it. */
  follow(file: string): string {
    return this.#committed.get(this.nameBefore(file))?.to ?? file
  }

  /** The commits that changed a file, newest first. */
  stepsOf = once((change: FileDiff): Step[] => {
    let file = this.nameOf(change)
    return this.#commits.flatMap(commit => {
      const done = commit.files.get(file)
      if (!done) return []
      const step = { ...done, commit, file }
      file = done.from ?? file
      return [step]
    })
  })

  /** The changes that a thread is on: its lines, or all in its file or in the diff. */
  async partsOf(thread: Thread, file: string | null): Promise<Part[]> {
    if (file === null) return this.files.map(change => ({ change }))
    const change = changeTo(this.files, file)
    return change ? [await this.partOf(thread, change)] : []
  }

  async partOf(thread: Thread, change: FileDiff): Promise<Part> {
    const lines = thread.anchor ? findLines(thread, (await this.#read(change)).rows) : null
    return lines?.some(isChanged) ? { change, lines } : { change }
  }

  /** The commit that completed some changes, if they are all there as of a later one or itself. */
  async findCommit(part: Part, last = this.#commits[0]): Promise<LoggedCommit | undefined> {
    let found: LoggedCommit | undefined
    for (const step of this.stepsOf(part.change)) {
      if (this.#commits.indexOf(step.commit) < this.#commits.indexOf(last!)) continue
      if (!await this.#took(part, step)) break
      found = step.commit
    }
    return found
  }

  async #took({ change, lines }: Part, step: Step): Promise<boolean> {
    const { from, to, part } = change
    const mode = /^new mode (\d+)$/m.exec(part)?.[1]
    if (!lines && ((from !== to && step.file === from) || (mode && mode !== step.mode))) return false
    // A renamed file whose old name wasn't removed still has its deleted lines there.
    if (step.file !== from && !this.#committed.has(from) && !lines?.every(({ right }) => right !== null)) return false
    const id = newBlobId(part)
    if (id === null || id === step.now) return true
    if (/^0+$/.test(step.now!)) return false
    return tookLines(lines ?? (await this.#read(change)).rows.rows.filter(isChanged), await this.#compare(change)(step))
  }

  #read = once(async (change: FileDiff) => {
    const id = newBlobId(change.part)
    const [was, edited] = await Promise.all([
      this.#readFile(this.#diff.from, change.from),
      id ? textOrNone(readNewVersion(this.#projectDir, this.#diff.diff, id)) : ''
    ])
    return { was, edited, rows: fileRows(change.part, fileLines(edited)) }
  })

  /** How a commit's version of a file differs from the two that the diff is between. */
  #compare = once((change: FileDiff) => once(async ({ commit, file }: Step): Promise<Committed> => {
    const [{ was, edited }, now] = await Promise.all([this.#read(change), this.#readFile(commit.hash, file)])
    const [sinceOld, sinceEdited] = await Promise.all([compare(was, now), compare(edited, now)])
    return { sinceOld, sinceEdited }
  }))

  #readFile(commit: string, path: string): Promise<string> {
    return textOrNone(run('git', ['cat-file', 'blob', `${commit}:${path}`], { cwd: this.#projectDir, maxBuffer: MAX_OUTPUT_BYTES }).then(({ stdout }) => stdout))
  }
}

interface Committed {
  sinceOld: Hunk[]
  sinceEdited: Hunk[]
}

/** The rows that a thread's line or range is on, or null when any of them changed. */
function findLines({ side, anchor, start, code, commit, keptAt }: Thread, rows: FileRows): FileRow[] | null {
  // A line of another version of the file has no place in the diff.
  return !anchor || commit || keptAt ? null : findRows({ side, anchor, start, code } as CommentTarget, rows)
}

function isChanged({ left, right }: FileRow): boolean {
  return left === null || right === null
}

/** Whether some lines were changes, and all of them have been committed. */
function tookLines(lines: FileRow[], { sinceOld, sinceEdited }: Committed): boolean {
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
  return Promise.all(stashes.filter(({ made }) => made + 1000 > since).map(async ({ fields: [parents = ''], made, files }) => {
    // A stash keeps untracked files in a commit of their own, its third parent.
    const [from = '', , untracked] = parents.split(' ')
    const [committed, { stdout }] = await Promise.all([
      readChanges(projectDir, from, commit),
      untracked ? run('git', ['ls-tree', '-r', '-z', '--name-only', '--full-tree', untracked], { cwd: projectDir, maxBuffer: MAX_OUTPUT_BYTES }) : { stdout: '' }
    ])
    const names = [...files.keys(), ...stdout.split('\0')].flatMap(file => [file, committed.get(file)?.to ?? file])
    return { made, files: new Map(names.map(file => [file, {}])) }
  }))
}

/** Read commits from a git command that lists them, with the files each one changed. */
async function readList(projectDir: string, command: string[], format: string, ...revisions: string[]): Promise<(Listed & { fields: string[] })[]> {
  const { stdout } = await run('git', [
    ...command, '-z', '--raw', '-M', '--no-abbrev', '--no-show-signature', `--format=%x01%ct%x09${format}`, ...revisions
  ], { cwd: projectDir, maxBuffer: MAX_OUTPUT_BYTES })
  return stdout.split('\x01').slice(1).map(entry => {
    const [head = ''] = entry.split('\0', 1)
    const [made, ...fields] = head.split('\t')
    return { fields, made: Number(made) * 1000, files: parseChanges(entry.slice(head.length)) }
  })
}

/** The files that differ between two commits. */
async function readChanges(projectDir: string, from: string, to: string): Promise<FileChanges> {
  const { stdout } = await run('git', ['diff-tree', '-r', '-z', '-M', from, to], { cwd: projectDir, maxBuffer: MAX_OUTPUT_BYTES })
  return parseChanges(stdout)
}

/** Read git's raw format: `:mode mode blob blob status`, then the path, or for a rename the old path and the new. */
function parseChanges(raw: string): FileChanges {
  const files: FileChanges = new Map()
  for (const [, mode, was, now, from, path = ''] of raw.matchAll(/:\d+ (\d+) (\w+) (\w+) (?:R\d+\0([^\0]+)|\w+)\0([^\0]+)\0/g)) {
    files.set(path, { was, now, mode, ...(from && { from }) })
    if (from) files.set(from, { was, to: path })
  }
  return files
}

/** The name that a file had in a commit, from the one it has in the newest of a list that goes back to it. */
function nameIn(commits: LoggedCommit[], file: string, hash: string): string {
  for (const commit of commits) {
    if (commit.hash === hash) break
    file = commit.files.get(file)?.from ?? file
  }
  return file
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

/** Work something out only once for each key, however many threads need it. */
function once<K, V>(read: (key: K) => V): (key: K) => V {
  const results = new Map<K, V>()
  return key => {
    if (!results.has(key)) results.set(key, read(key))
    return results.get(key)!
  }
}
