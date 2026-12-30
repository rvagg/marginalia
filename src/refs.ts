import { CommandTimeout, run, type RunOptions } from './commands.js'

const MAX_MATCHES = 50
// Reading a long history on every keystroke would be slow.
const SEARCHED_COMMITS = 1000
const RESOLVE_TIMEOUT_MS = 2000
// :/text and ref^{/text}, which search commit messages. A branch or tag can't have such a name.
const MESSAGE_SEARCH = /^:\/|\^\{\//

export interface Base {
  /** What to review against, unambiguous to git. */
  ref: string
  /** The commit's subject, where the ref doesn't speak for itself. */
  label?: string
}

export interface BaseMatches {
  matches: Base[]
  /** Whether more matched than are listed. */
  more: boolean
}

export interface BaseSearch {
  /** The query itself, when it names a commit in any way git understands. */
  exact: Base | null
  /** Local and remote-tracking branches. */
  branches: BaseMatches
  tags: BaseMatches
  /** From HEAD's recent history. */
  commits: BaseMatches
}

/**
 * Find bases to review against whose name, commit hash or subject contains
 * `query` in any case, newest first. An empty query matches everything.
 */
export async function searchBases(projectDir: string, query: string, timeout?: number): Promise<BaseSearch> {
  const opts = { cwd: projectDir, maxBuffer: 64 * 1024 * 1024, timeout }
  const [exact, branches, tags, commits] = await Promise.all([
    // An expression such as :/text can search the whole history. Past the limit, the lists are still of use.
    query ? resolve(query, { ...opts, timeout: RESOLVE_TIMEOUT_MS }).catch(() => null) : null,
    searchRefs(query, '-committerdate', ['refs/heads', 'refs/remotes'], opts),
    searchRefs(query, '-creatordate', ['refs/tags'], opts),
    searchCommits(query, opts)
  ])
  // A word such as "added" can also abbreviate a hash; a branch or tag containing it is likelier meant.
  const doubtful = exact && /^[0-9a-f]{4,6}$/i.test(query) &&
    branches.matches.length + tags.matches.length > 0 && !await isRefName(query, opts)
  return { exact: doubtful ? null : exact, branches, tags, commits }
}

/**
 * A base that stays put while it's reviewed against. A search of commit
 * messages becomes the hash of the commit it finds, since the next commit could
 * match it too. Any other base, or a search that finds nothing, is returned as is.
 */
export async function settleBase(projectDir: string, base: string, timeout?: number): Promise<string> {
  if (!MESSAGE_SEARCH.test(base)) return base
  return (await resolve(base, { cwd: projectDir, maxBuffer: 1024 * 1024, timeout }))?.ref ?? base
}

/** The full hash of the commit a ref or expression names, or null if it doesn't name one. */
export async function findCommit(projectDir: string, ref: string, timeout?: number): Promise<string | null> {
  const opts = { cwd: projectDir, maxBuffer: 1024 * 1024, timeout }
  try {
    const commit = await findObject(`${await findObject(ref, opts)}^{commit}`, opts)
    return /^[0-9a-f]+$/.test(commit) ? commit : null
  } catch (err) {
    if (err instanceof CommandTimeout) throw err
    return null
  }
}

/** Whether a branch or tag has exactly this name. */
async function isRefName(name: string, opts: RunOptions): Promise<boolean> {
  const refs = [`refs/heads/${name}`, `refs/tags/${name}`]
  const { stdout } = await run('git', ['for-each-ref', '--format=%(refname)', ...refs], opts)
  // Git also lists what's under each, such as 1234/fix.
  return lines(stdout).some(ref => refs.includes(ref))
}

async function searchRefs(query: string, sort: string, namespaces: string[], opts: RunOptions): Promise<BaseMatches> {
  const { stdout } = await run(
    'git', ['for-each-ref', `--sort=${sort}`, '--format=%(refname)%09%(symref)', ...namespaces], opts)
  const names: string[] = []
  for (const line of lines(stdout)) {
    const [name = '', symref] = line.split('\t')
    // A symbolic ref such as origin/HEAD only aliases a branch.
    if (!symref && contains(name.replace(/^refs\/[^/]+\//, ''), query)) names.push(name)
  }
  const { matches, more } = cap(names)
  if (!matches.length) return { matches: [], more }

  // Git's own short names tell a branch from a tag of the same name. Making them is too slow for every ref.
  const { stdout: shortened } = await run(
    'git', ['for-each-ref', '--format=%(refname)%09%(refname:short)', ...matches], opts)
  const short = new Map(lines(shortened).map(line => line.split('\t') as [string, string]))
  return { matches: matches.flatMap(name => short.has(name) ? [{ ref: short.get(name)! }] : []), more }
}

async function searchCommits(query: string, opts: RunOptions): Promise<BaseMatches> {
  try {
    const commits = await log([`-n${SEARCHED_COMMITS}`, 'HEAD'], opts)
    return cap(commits.filter(({ ref, label }) => ref.startsWith(query.toLowerCase()) || contains(label, query)))
  } catch (err) {
    if (err instanceof CommandTimeout) throw err
    // Before the first commit.
    return { matches: [], more: false }
  }
}

async function resolve(query: string, opts: RunOptions): Promise<Base | null> {
  try {
    // Not query^{commit}, which :/text would take as part of the text. The log is empty for a file or tree.
    const [commit] = await log(['-n1', await findObject(query, opts)], opts)
    return commit ? { ref: MESSAGE_SEARCH.test(query) ? commit.ref : query, label: commit.label } : null
  } catch (err) {
    if (err instanceof CommandTimeout) throw err
    return null
  }
}

async function findObject(expression: string, opts: RunOptions): Promise<string> {
  const { stdout } = await run('git', ['rev-parse', '--verify', '--quiet', '--end-of-options', expression], opts)
  return stdout.trim()
}

async function log(args: string[], opts: RunOptions): Promise<Array<Required<Base>>> {
  const { stdout } = await run('git', ['log', '--no-show-signature', '--format=%h%x09%s', ...args], opts)
  return lines(stdout).map((line) => {
    const tab = line.indexOf('\t')
    return { ref: line.slice(0, tab), label: line.slice(tab + 1) }
  })
}

function contains(text: string, query: string): boolean {
  return text.toLowerCase().includes(query.toLowerCase())
}

function cap<T>(found: T[]): { matches: T[], more: boolean } {
  return { matches: found.slice(0, MAX_MATCHES), more: found.length > MAX_MATCHES }
}

function lines(output: string): string[] {
  return output.split('\n').filter(Boolean)
}
