import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildTree, treeKey, type TreeNode } from '../ui/file-tree.js'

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

test('keys move through the rows on show, and open and close directories', () => {
  const row = (ariaLevel: string, ariaExpanded: string | null = null) => ({ ariaLevel, ariaExpanded })
  const src = row('1', 'true')
  const lib = row('2', 'false')
  const app = row('2')
  const readme = row('1')
  const rows = [src, lib, app, readme]
  const cases: Array<[typeof src, string, unknown]> = [
    [src, 'ArrowDown', lib], [readme, 'ArrowDown', null], [lib, 'ArrowUp', src], [src, 'ArrowUp', null],
    [app, 'Home', src], [src, 'End', readme], [src, 'Home', src],
    [src, 'ArrowRight', lib], [lib, 'ArrowRight', 'press'], [app, 'ArrowRight', null],
    [src, 'ArrowLeft', 'press'], [lib, 'ArrowLeft', src], [app, 'ArrowLeft', src], [readme, 'ArrowLeft', null],
    [app, 'Enter', 'press'], [src, ' ', 'press'], [app, 'x', undefined], [app, 'Tab', undefined]
  ]
  for (const [from, key, expected] of cases) assert.equal(treeKey(rows, from, key), expected, `${key} from row ${rows.indexOf(from) + 1}`)
})
