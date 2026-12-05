import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareTreePaths, sortFileDiffs } from '../ui/file-order.js'

test('compareTreePaths lists directories before files at each level', () => {
  const paths = ['README.md', 'ui/app.js', 'src/z.ts', 'AGENTS.md', 'src/a/b.ts', 'ui/anchor.d.ts', 'src/a.ts']
  assert.deepEqual(paths.sort(compareTreePaths), [
    'src/a/b.ts', 'src/a.ts', 'src/z.ts', 'ui/anchor.d.ts', 'ui/app.js', 'AGENTS.md', 'README.md'
  ])
})

test('compareTreePaths ignores case', () => {
  assert.deepEqual(['b.md', 'A.md', 'a.ts'].sort(compareTreePaths), ['A.md', 'a.ts', 'b.md'])
})

test('sortFileDiffs reorders file sections and keeps each intact', () => {
  const file = (path: string) => `diff --git a/${path} b/${path}\nindex 1..2 100644\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-x\n+y\n`
  const diff = file('README.md') + file('ui/app.js') + file('src/a.ts')
  assert.equal(sortFileDiffs(diff), file('src/a.ts') + file('ui/app.js') + file('README.md'))
})

test('sortFileDiffs orders a rename by its new path', () => {
  const rename = 'diff --git a/z.md b/docs/z.md\nsimilarity index 100%\nrename from z.md\nrename to docs/z.md\n'
  const added = 'diff --git a/a.md b/a.md\nnew file mode 100644\n'
  assert.equal(sortFileDiffs(added + rename), rename + added)
})
