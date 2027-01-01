import assert from 'node:assert/strict'
import { test } from 'node:test'
import { folderNames } from '../ui/worktrees.js'

test('folders are named by as much of their paths as tells them apart', () => {
  const names = (...dirs: string[]) => [...folderNames(dirs).values()]
  assert.deepEqual(names('/git/shop'), ['shop'])
  assert.deepEqual(names('/git/shop', '/git/shop-search', '/git/shop/.trees/fix'), ['shop', 'shop-search', 'fix'])
  assert.deepEqual(names('/git/shop', '/work/shop', '/git/other'), ['git/shop', 'work/shop', 'other'])
  assert.deepEqual(names('C:\\git\\shop', 'D:\\git\\shop'), ['C:/git/shop', 'D:/git/shop'])
  assert.deepEqual(names('/shop', '/git/shop', '/'), ['shop', 'git/shop', '/'])
})
