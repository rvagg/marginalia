import { compare, fileDiffs, moveRange, type FileDiff, type Hunk } from './code.js'
import { CommandTimeout, newQueue, run } from './commands.js'
import type { DiffResult, WorkingDiff } from './diff.js'
import type { Commit, Thread } from './threads.js'
import { fileLines, fileRows, findRows, type CommentTarget, type FileRow, type FileRows } from '../ui/expand.js'

// Enough to list threads by commit, without reading all that a pull brings.
const MAX_COMMITS = 200
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024
const MAX_COMMANDS = 8
const NO_BLOB = /^0+$/

/** A file's changes in some diff, and the name that the file has now. */
export interface Change extends FileDiff {
  file: string
}

interface LoggedCommit extends Commit {
  files: string[]
}

/** What became of a file between two commits. */
interface FileChange {
  was?: string
  /** The ID of its blob, all zeros once it's deleted. */
  now?: string
  /** Its new name, if it was renamed. */
  to?: string
}

/** What happened from one diff to the next, other than what the diffs show. */
interface History {
  /** The commits that are new, newest first. */
  added: LoggedCommit[]
  /** What the commits changed. */
  files: Map<string, FileChange>
  /** What changed in the working tree, committed or not. */
  working: Map<string, FileChange>
  /** The commits that threads were put away with, or are listed under, and that are gone. */
  lost: Set<string>
}

/** From one diff to the next, and what became of the changes in earlier ones. */
export class Step {
  /** The commit that the diff starts from. */
  readonly start: string
  readonly added: LoggedCommit[]
  readonly lost: Set<string>
  readonly #projectDir: string
  /** Whether the diff starts from another commit. */
  readonly #moved: boolean
  readonly #before: Changes
  readonly #now: Changes
  readonly #committed: Map<string, FileChange>
  readonly #working: Map<string, FileChange>
  readonly #queue = newQueue(MAX_COMMANDS)

  constructor(projectDir: string, before: DiffResult, after: DiffResult, { added, lost, files, working }: History) {
    this.#projectDir = projectDir
    this.#moved = before.from !== after.from
    this.#before = new Changes(before)
    this.#now = new Changes(after)
    this.#committed = files
    this.#working = working
    this.start = after.from
    this.added = added
    this.lost = lost
  }

  changesBefore(file: string | null): Change[] {
    return this.#before.of(file)
  }

  changesNow(file: string | null): Change[] {
    return this.#now.of(file)
  }

  /** A file's name now. One that the diff renames is known by its old name as well. */
  follow(file: string): string {
    const { from, to } = this.#before.find(file) ?? { from: file, to: file }
    const moved = this.#working.get(to)?.to
    const committed = this.#committed.get(from)?.to
    const now = this.#now.find(file)
    // When it has moved, a file with its name is another.
    const isTaken = moved !== undefined || (file === from && committed !== undefined)
    if (now && (now.to !== file || !(isTaken || marksOf(now).includes(`-${file}`)))) return file
    return moved ?? committed ?? to
  }

  /** Changes in an earlier diff, under the names their files have now. */
  rename(changes: Change[]): Change[] {
    return changes.map(change => ({ ...change, file: this.follow(change.file) }))
  }

  /** Whether some file was committed just as it was. Otherwise the commits may be someone else's, as in a pull. */
  get tookFile(): boolean {
    return this.#before.all.some(({ from, to, part }) => {
      const now = this.#committed.get(this.follow(to))?.now
      // A diff gives no blobs for a file whose content is the same, under another name or mode.
      return now !== undefined && now === (blobsOf(part)?.[1] ?? this.#committed.get(from)?.was)
    })
  }

  /** The commit to list a thread under: of those that are new, or some of them, the last to change its file. */
  newest(file: string | null, commits = this.added): LoggedCommit | undefined {
    return commits.find(({ files }) => file !== null && files.includes(file)) ?? commits[0]
  }

  /** The commit that took the place of one that's gone: a rebase or an amend keeps the time, and mostly the subject. */
  findAgain({ hash, at, subject }: Commit, file: string | null): LoggedCommit | undefined {
    if (!this.lost.has(hash)) return undefined
    const written = this.added.filter(commit => commit.at === at)
    return this.newest(file, written.filter(commit => commit.subject === subject)) ?? this.newest(file, written)
  }

  /** The rows of a file's changes that a thread is on, if any of them is a change. */
  async linesOf({ side, anchor, start, code, commit, keptAt }: Thread, change: Change): Promise<FileRow[] | undefined> {
    // A line of another version of the file has no place in the diff.
    if (!anchor || commit || keptAt) return undefined
    const lines = findRows({ side, anchor, start, code } as CommentTarget, await this.#rowsOf(change.part))
    return lines?.some(isChanged) ? lines : undefined
  }

  /** Whether the diff has any of the changes that a thread is about. */
  async isPending(thread: Thread, changes: Change[]): Promise<boolean> {
    for (const change of changes) {
      // All or part of it may be under a name that the file had before.
      for (const now of new Set([change.file, change.to, change.from].map(file => this.#now.find(file)))) {
        if (now && await this.#shares(thread, change, now)) return true
      }
    }
    return false
  }

  /** Whether the commit that the diff starts from has all the changes that a thread is about. */
  async isCommitted(thread: Thread, changes: Change[]): Promise<boolean> {
    const all = await Promise.all(changes.map(async change => {
      const blobs = blobsOf(change.part)
      if (!blobs) return this.#hasNameAndMode(change)
      const [was, edited] = blobs
      const committed = await this.#blobAtStart(change.file)
      if (committed === edited) return true
      // The commit may have the file under a name that git doesn't connect with this one.
      if (!committed || NO_BLOB.test(committed)) return false
      const [older, newer] = await Promise.all([this.#compare(was, committed), this.#compare(edited, committed)])
      if (!older || !newer) return false
      return tookLines(await this.linesOf(thread, change) ?? await this.#changesOf(change.part), older, newer)
    }))
    return all.length > 0 && all.every(Boolean)
  }

  /** Whether two diffs of a file have a change in common that a thread is about. */
  async #shares(thread: Thread, change: Change, now: Change): Promise<boolean> {
    const changedLines = [...this.#linesIn(change.part)]
    const isThere = (line: string) => this.#linesIn(now.part).has(line)
    const both = changedLines.filter(isThere)
    // The file may have another name since.
    const had = marksOf(change).map(mark => mark === `+${change.to}` ? `+${change.file}` : mark)
    const marks = marksOf(now).filter(mark => had.includes(mark))
    if (!marks.length && !both.length) return false
    // Comparing the files with each edit would cost too much when all they share is a bracket or an empty line, as most do.
    const isLikely = this.#moved || marks.length || both.some(line => isTelling(line) || textsOf(thread).includes(line.slice(1)))
    if (!isLikely && changedLines.some(isTelling)) return false

    const lines = await this.linesOf(thread, change)
    if (!lines && marks.length) return true
    const shared = lines ? lines.filter(isChanged).map(textOf).filter(isThere) : both
    if (!shared.length) return false
    // A line that the old version doesn't have was added, and is the same change wherever it has moved to.
    const old = await this.#oldLines(now.part)
    if (shared.some(line => isTelling(line) && !old.has(line.slice(1)))) return true
    const [was, is] = [blobsOf(change.part), blobsOf(now.part)]
    if (!was || !is) return false
    const [older, newer] = await Promise.all([this.#compare(was[0], is[0]), this.#compare(was[1], is[1])])
    // It may, for all git can say.
    if (!older || !newer) return true
    const changed = new Set((await this.#changesOf(now.part)).map(({ name }) => name))
    return (lines ?? await this.#changesOf(change.part)).filter(isChanged).some(({ left, right }) =>
      changed.has(right === null ? `L${follow(left!, older)}` : `R${follow(right, newer)}`))
  }

  /** Whether the commit that the diff starts from has a file's new name and mode. */
  async #hasNameAndMode({ file, from, to, part }: Change): Promise<boolean> {
    const [now, old] = await Promise.all([this.#lookUp(this.#now.find(file)?.from ?? file), from === to ? null : this.#lookUp(from)])
    const mode = /^new mode (\d+)/m.exec(part)?.[1] ?? now?.mode
    return now !== null && old === null && now.mode === mode
  }

  /** The ID of a file's blob in the commit that the diff starts from, or null or all zeros when it has none. */
  async #blobAtStart(file: string): Promise<string | null> {
    const change = this.#now.find(file)
    const name = change?.from ?? file
    // Mostly the diff says, so git needn't be asked about each file.
    return (change && blobsOf(change.part)?.[0]) ?? this.#committed.get(name)?.now ?? (await this.#lookUp(name))?.blob ?? null
  }

  /** A file in the commit that the diff starts from. */
  #lookUp = once(async (file: string): Promise<{ mode: string, blob: string } | null> => {
    const found = await this.#queue(() => run('git', ['--literal-pathspecs', 'ls-tree', '-z', '--full-tree', this.start, '--', file], { cwd: this.#projectDir }).catch(nullUnlessSlow))
    const [, mode, blob] = /^(\d+) \w+ (\w+)\t/.exec(found?.stdout ?? '') ?? []
    return mode && blob ? { mode, blob } : null
  })

  /** A blob's text, or null when git no longer has it or it isn't a file's, such as a submodule's commit. */
  #read = once(async (blob: string): Promise<string | null> => NO_BLOB.test(blob) ? '' :
    this.#queue(() => run('git', ['cat-file', 'blob', blob], { cwd: this.#projectDir, maxBuffer: MAX_OUTPUT_BYTES }).then(({ stdout }) => stdout, nullUnlessSlow)))

  #compareOnce = once(async (blobs: string): Promise<Hunk[] | null> => {
    const [before = null, after = null] = await Promise.all(blobs.split('\0').map(this.#read))
    return before === null || after === null ? null : this.#queue(() => compare(before, after))
  })

  /** Where two blobs differ, or null when either can't be read. */
  async #compare(before: string, after: string): Promise<Hunk[] | null> {
    return before === after ? [] : this.#compareOnce(`${before}\0${after}`)
  }

  /** The changed lines in a file's part of a diff, as they are there. */
  #linesIn = once((part: string): Set<string> => new Set(part.slice(part.search(/^@@ /m)).match(/^[+-][^\r\n]*/gm)))

  #rowsOf = once(async (part: string): Promise<FileRows> => fileRows(part, fileLines(await this.#read(blobsOf(part)?.[1] ?? '0') ?? '')))

  #changesOf = once(async (part: string): Promise<FileRow[]> => (await this.#rowsOf(part)).rows.filter(isChanged))

  /** The lines of a file's old version. */
  #oldLines = once(async (part: string): Promise<Set<string>> => new Set((await this.#rowsOf(part)).left.values()))
}

/** A diff's changes by file. */
class Changes {
  readonly all: Change[]
  readonly #byName: Map<string, Change>

  constructor({ diff }: DiffResult) {
    this.all = fileDiffs(diff).map(change => ({ ...change, file: change.to }))
    this.#byName = new Map([...this.all.map(change => [change.from, change] as const), ...this.all.map(change => [change.to, change] as const)])
  }

  /** The changes to a file, given either of its names. */
  find(file: string): Change | undefined {
    return this.#byName.get(file)
  }

  /** The changes to a file, or all of them for a thread without one. */
  of(file: string | null): Change[] {
    return file === null ? this.all : [this.find(file) ?? []].flat()
  }
}

/** The IDs of a file's old and new versions, or null when only its name or mode changed. */
function blobsOf(part: string): [was: string, now: string] | null {
  const [, was, now] = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/m.exec(part) ?? []
  return was && now ? [was, now] : null
}

/**
 * What changed about a file, other than its lines: a name that goes or comes, of which a rename has both, a mode, or
 * a binary file's new version. A commit may have only some of these.
 */
function marksOf({ from, to, part }: FileDiff): string[] {
  const [head = ''] = part.split(/^@@ /m, 1)
  return [
    ...from !== to || /^deleted file mode /m.test(head) ? [`-${from}`] : [],
    ...from !== to || /^new file mode /m.test(head) ? [`+${to}`] : [],
    ...head.match(/^new mode .+/gm) ?? [],
    ...head.match(/(?<=^index \w+\.\.)\w+(?=.*\nBinary files )/m) ?? []
  ]
}

/** Whether a line says something, unlike a lone bracket, which any two changes may have in common. */
function isTelling(line: string): boolean {
  return /[\p{L}\p{N}]/u.test(line)
}

/** The text of the lines that a thread is on, as it was when it began. */
function textsOf({ anchor, start, code }: Thread): string[] {
  const ends = [anchor, start] as ({ text?: string } | undefined)[]
  return [...ends.flatMap(end => end?.text ?? []), ...code?.split('\n') ?? []]
}

function isChanged({ left, right }: FileRow): boolean {
  return left === null || right === null
}

/** A changed line as it is in the diff. */
function textOf({ right, text }: FileRow): string {
  return (right === null ? '-' : '+') + text
}

/** Whether a commit has some changed lines, from how its version of the file differs from the old and the new one that they were between. */
function tookLines(lines: FileRow[], sinceOld: Hunk[], sinceNew: Hunk[]): boolean {
  const changed = lines.filter(isChanged)
  return changed.length > 0 && changed.every(({ left, right }) => {
    if (right === null) return follow(left!, sinceOld) === null
    // It has to be new there as well, or it's one just like it that was there before.
    const now = follow(right, sinceNew)
    return now !== null && sinceOld.some(({ newStart, newCount }) => isWithin(now, newStart, newCount))
  })
}

/** Where a line is in another version of its file, or null if it was changed. */
function follow(line: number, hunks: Hunk[]): number | null {
  return hunks.some(({ oldStart, oldCount }) => isWithin(line, oldStart, oldCount)) ? null : moveRange([line, line], hunks)![0]
}

function isWithin(line: number, start: number, count: number): boolean {
  return start <= line && line < start + count
}

/** What happened from one diff to the next, and which of `commits` are gone. */
export async function readHistory(projectDir: string, before: WorkingDiff, after: WorkingDiff, commits: string[]): Promise<History> {
  const [history, working] = await Promise.all([readCommits(projectDir, before.from, after.from, commits), readWorking(projectDir, before.tree, after.tree)])
  return { ...history, working }
}

async function readCommits(projectDir: string, from: string, to: string, commits: string[]): Promise<Omit<History, 'working'>> {
  if (from === to) return { added: [], files: new Map(), lost: new Set() }
  const exists = await run('git', ['cat-file', '-e', from], { cwd: projectDir }).catch(nullUnlessSlow)
  // It was undone, and git has since deleted it.
  if (!exists) return { added: await readLog(projectDir, to), files: new Map(), lost: new Set(commits) }
  const [added, files, lost] = await Promise.all([readLog(projectDir, to, `^${from}`), readChanges(projectDir, from, to), readLost(projectDir, commits, to)])
  return { added, files, lost }
}

async function readWorking(projectDir: string, before?: string, after?: string): Promise<Map<string, FileChange>> {
  if (!before || !after || before === after) return new Map()
  return await readChanges(projectDir, before, after).catch(nullUnlessSlow) ?? new Map()
}

/** The commits in some history, newest first. An empty tree has none. */
async function readLog(projectDir: string, ...commits: string[]): Promise<LoggedCommit[]> {
  const { stdout } = await run('git', [
    'log', `--max-count=${MAX_COMMITS}`, '-z', '--name-only', '--no-renames', '--no-show-signature', '--format=%x01%H%x09%at%x09%s', ...commits
  ], { cwd: projectDir, maxBuffer: MAX_OUTPUT_BYTES })
  return stdout.split('\x01').slice(1).map(entry => {
    const [head = '', ...files] = entry.split('\0')
    const [hash = '', at, ...subject] = head.split('\t')
    return { hash, at: Number(at), subject: subject.join('\t'), files: files.map(file => file.replace(/^\n/, '')) }
  })
}

/** Which of some commits aren't in the history of another. Leaves out any that git has deleted. */
async function readLost(projectDir: string, commits: string[], history: string): Promise<Set<string>> {
  if (!commits.length) return new Set()
  const { stdout } = await run('git', ['rev-list', '--ignore-missing', ...new Set(commits), `^${history}`], { cwd: projectDir, maxBuffer: MAX_OUTPUT_BYTES })
  return new Set(stdout.split('\n'))
}

/** The files that differ between two commits or trees. With -B, one whose content moved is a rename though another file took its name. */
async function readChanges(projectDir: string, from: string, to: string): Promise<Map<string, FileChange>> {
  const { stdout } = await run('git', ['diff-tree', '-r', '-z', '-B', '-M', from, to], { cwd: projectDir, maxBuffer: MAX_OUTPUT_BYTES })
  const files = new Map<string, FileChange>()
  // `:mode mode blob blob status`, then the path, or for a rename the old path and the new. It's a copy when the old path is another file now.
  for (const [, was, now, old, path = ''] of stdout.matchAll(/:\d+ \d+ (\w+) (\w+) (?:[RC]\d+\0([^\0]+)|\w+)\0([^\0]+)\0/g)) {
    files.set(path, { ...files.get(path), ...(old ? { now } : { was, now }) })
    if (old) files.set(old, { ...files.get(old), was, to: path })
  }
  return files
}

/** Take a failed command as finding nothing, unless it ran out of time. */
function nullUnlessSlow(err: Error): null {
  if (err instanceof CommandTimeout) throw err
  return null
}

/** Work something out only once for each key, however many threads need it. */
function once<T>(read: (key: string) => T): (key: string) => T {
  const results = new Map<string, T>()
  return key => {
    if (!results.has(key)) results.set(key, read(key))
    return results.get(key)!
  }
}
