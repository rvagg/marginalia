import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { TestContext } from 'node:test'

/** Makes a `codex` that notes the messages it's asked to queue, until the test ends. It needs a POSIX shell. */
export function fakeCodex(t: TestContext) {
  const bin = mkdtempSync(join(tmpdir(), 'marginalia-codex-'))
  t.after(() => { rmSync(bin, { recursive: true, force: true }) })
  const [state, log, checks] = [join(bin, 'state'), join(bin, 'log'), join(bin, 'checks')]
  writeFileSync(join(bin, 'codex'), `#!/bin/sh
case "$*" in *--help) echo check >> '${checks}';; esac
case "$(cat '${state}') $*" in
  refusing*--help) sleep 0.5; echo 'Usage: codex queue --thread <THREAD> --message <TEXT>';;
  hanging*) exec sleep 300;;
  old*--help) echo 'Usage: codex [OPTIONS] [PROMPT]';;
  *--help) echo 'Usage: codex queue --thread <THREAD> --message <TEXT>';;
  working*) shift; echo "$*" >> '${log}';;
  *) echo 'Error: no such thread' >&2; exit 1;;
esac
`)
  chmodSync(join(bin, 'codex'), 0o755)
  const become = (how: 'working' | 'refusing' | 'old' | 'hanging') => { writeFileSync(state, how) }
  become('working')
  const lines = (file: string) => existsSync(file) ? readFileSync(file, 'utf-8').trim().split('\n') : []
  return {
    path: bin + delimiter + process.env.PATH,
    /** Change what it does. When refusing messages, it's slow to say that it takes them. */
    become,
    /** What each message was queued with, in order. */
    queued: () => lines(log),
    /** How many times it has been asked whether it takes messages. */
    checks: () => lines(checks).length
  }
}
