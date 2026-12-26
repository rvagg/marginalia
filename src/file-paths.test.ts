import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { filePaths } from '../ui/file-paths.js'

const dir = mkdtempSync(join(tmpdir(), 'marginalia-paths-'))
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' })
const write = (path: string, text: string) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), text)
}

test('paths are read from the diffs git writes, whatever is in them', () => {
  git('init', '-q')
  const unusual = ['plain.txt', 'my b/two words.txt', 'café/日本.txt']
  // Windows doesn't allow these in a file name.
  if (process.platform !== 'win32') unusual.push('tab\there "quoted" back\\slash.txt')
  for (const [i, path] of unusual.entries()) {
    write(path, `file ${i}\n`)
    write('from/' + path, `${path}\n`.repeat(20))
  }
  write('gone.txt', 'gone\n')
  git('add', '-A')
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'one')
  for (const path of unusual) {
    write(path, 'changed\n')
    mkdirSync(dirname(join(dir, 'to', path)), { recursive: true })
    renameSync(join(dir, 'from', path), join(dir, 'to', path))
  }
  rmSync(join(dir, 'gone.txt'))
  write('empty.txt', '')
  git('add', '-A')

  const expected = [
    ...unusual.map(path => ({ from: path, to: path })),
    ...unusual.map(path => ({ from: 'from/' + path, to: 'to/' + path })),
    { from: 'gone.txt', to: 'gone.txt' },
    { from: 'empty.txt', to: 'empty.txt' }
  ]
  const byPath = (a: { to: string }, b: { to: string }) => a.to < b.to ? -1 : 1
  for (const quotePath of ['true', 'false']) {
    const diff = git('-c', `core.quotePath=${quotePath}`, 'diff', '--cached', '--find-renames', '--src-prefix=a/', '--dst-prefix=b/')
    const found = diff.split(/(?=^diff --git )/m).map(filePaths)
    assert.deepEqual(found.sort(byPath), expected.toSorted(byPath), `core.quotePath=${quotePath}`)
  }
})
