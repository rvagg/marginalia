import { execFile as execFileCb } from 'node:child_process'
import { promisify } from 'node:util'

const execFile = promisify(execFileCb)

const MAX_BRANCHES = 50
const MAX_COMMITS = 10

export interface BaseSuggestion {
  ref: string
  label?: string
}

/**
 * Suggest diff bases: local and remote-tracking branches, most recently
 * committed first, then recent commits on HEAD labelled by subject.
 * Returns an empty list when the directory has no refs or commits.
 */
export async function listBaseSuggestions(projectDir: string): Promise<BaseSuggestion[]> {
  const opts = { cwd: projectDir }
  const [branches, commits] = await Promise.all([
    execFile('git', ['for-each-ref', '--sort=-committerdate',
      '--format=%(symref)%09%(refname:short)', 'refs/heads', 'refs/remotes'], opts)
      .then(({ stdout }) => stdout, () => ''),
    execFile('git', ['log', `-n${MAX_COMMITS}`, '--format=%h%x09%s', 'HEAD'], opts)
      .then(({ stdout }) => stdout, () => '')
  ])

  const suggestions: BaseSuggestion[] = []
  for (const line of lines(branches)) {
    const [symref, ref] = line.split('\t')
    // Skip symbolic refs such as origin/HEAD, which only alias a branch.
    if (!symref && ref) suggestions.push({ ref })
    if (suggestions.length === MAX_BRANCHES) break
  }
  for (const line of lines(commits)) {
    const tab = line.indexOf('\t')
    suggestions.push({ ref: line.slice(0, tab), label: line.slice(tab + 1) })
  }
  return suggestions
}

function lines(output: string): string[] {
  return output.split('\n').filter(Boolean)
}
