import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import type { TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { cleanUp } from '../commands.js'

/** Puts a git in `dir` that hangs on commands containing the text given to `hangOn`, until that's given another. It needs a POSIX shell. */
export function hangingGit(dir: string) {
  const bin = join(dir, 'bin')
  const [trigger, pids] = [join(dir, 'hang-on'), join(dir, 'hung')]
  const git = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf-8' }).trim()
  mkdirSync(bin)
  writeFileSync(join(bin, 'git'), `#!/bin/sh
hangs() {
  # Gone with the test's folder, so that a git the test failed to stop doesn't wait forever.
  text=$(cat '${trigger}') || exit 1
  case "$*" in *"$text"*) ;; *) false;; esac
}
if hangs "$@"; then
  echo $$ >> '${pids}'
  while hangs "$@"; do sleep 0.1; done
fi
exec '${git}' "$@"
`)
  chmodSync(join(bin, 'git'), 0o755)
  const hangOn = (text: string) => { writeFileSync(trigger, text) }
  hangOn('nothing yet')
  return {
    path: bin + delimiter + process.env.PATH,
    hangOn,
    /** The processes that hung, once there is one. */
    async hung(): Promise<number[]> {
      for (let i = 0; i < 200 && !existsSync(pids); i++) await delay(25)
      return readFileSync(pids, 'utf-8').trim().split('\n').map(Number)
    }
  }
}

/** Has this process run a `hangingGit` until the test ends. */
export function useHangingGit(t: TestContext, dir: string) {
  const { PATH } = process.env
  const git = hangingGit(dir)
  process.env.PATH = git.path
  t.after(() => {
    process.env.PATH = PATH
    cleanUp()
  })
  return git
}

/** Whether every process has gone within `ms`. */
export async function goneWithin(ms: number, pids: number[]): Promise<boolean> {
  const alive = (pid: number) => { try { return process.kill(pid, 0) } catch { return false } }
  for (const end = Date.now() + ms; Date.now() < end; await delay(20)) {
    if (!pids.some(alive)) return true
  }
  return false
}
