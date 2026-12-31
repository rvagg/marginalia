import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { TestContext } from 'node:test'

/** Has this process run a git that notes when it starts and ends, until the test does. It needs a POSIX shell. */
export function countingGit(t: TestContext) {
  const { PATH } = process.env
  const bin = mkdtempSync(join(tmpdir(), 'marginalia-git-'))
  const log = join(bin, 'log')
  const git = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf-8' }).trim()
  // Slow enough that those started together overlap.
  writeFileSync(join(bin, 'git'), `#!/bin/sh
echo start >> '${log}'
sleep 0.02
'${git}' "$@"
code=$?
echo end >> '${log}'
exit $code
`)
  chmodSync(join(bin, 'git'), 0o755)
  writeFileSync(log, '')
  process.env.PATH = bin + delimiter + PATH
  t.after(() => {
    process.env.PATH = PATH
    rmSync(bin, { recursive: true, force: true })
  })
  return {
    /** The most that have run at once. */
    most(): number {
      let running = 0
      return Math.max(...readFileSync(log, 'utf-8').trim().split('\n').map(line => line === 'start' ? ++running : --running))
    }
  }
}
