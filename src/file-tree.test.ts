import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildTree, type TreeNode } from '../ui/file-tree.js'

const outline = (nodes: TreeNode[]): unknown[] =>
  nodes.map(n => n.type === 'file' ? n.name : { [n.name]: outline(n.children) })

test('buildTree lists directories first and merges single-directory chains', () => {
  const tree = buildTree(['README.md', 'src/lib/deep/a.ts', 'ui/app.js', 'ui/css/x.css', 'src/lib/deep/b.ts'])
  assert.deepEqual(outline(tree), [
    { 'src/lib/deep': ['a.ts', 'b.ts'] },
    { ui: [{ css: ['x.css'] }, 'app.js'] },
    'README.md'
  ])
  const merged = tree[0]
  assert.equal(merged?.path, 'src/lib/deep')
})

test('buildTree keeps a directory that holds a file beside its subdirectory', () => {
  assert.deepEqual(outline(buildTree(['a/b/c.js', 'a/d.js'])), [{ a: [{ b: ['c.js'] }, 'd.js'] }])
})
