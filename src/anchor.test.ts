import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAnchor, locateAnchor } from '../ui/anchor.js'

// One side of a file's diff: each hunk is a start line and its texts.
function side(...hunks: Array<[number, string[]]>): Map<number, string> {
  const lines = new Map<number, string>()
  for (const [start, texts] of hunks) {
    texts.forEach((text, i) => lines.set(start + i, text))
  }
  return lines
}

const FILE = ['a', 'b', 'c', 'target', 'd', 'e', 'f']

test('createAnchor captures up to three neighbours each side, nearest first', () => {
  assert.deepEqual(createAnchor(side([1, FILE]), 4), {
    line: 4, text: 'target', before: ['c', 'b', 'a'], after: ['d', 'e', 'f']
  })
})

test('createAnchor stops context at a gap between hunks', () => {
  const anchor = createAnchor(side([1, ['a', 'b']], [10, ['target', 'x']]), 10)
  assert.deepEqual(anchor?.before, [])
  assert.deepEqual(anchor?.after, ['x'])
})

test('createAnchor returns null for a line the diff does not show', () => {
  assert.equal(createAnchor(side([1, FILE]), 20), null)
})

test('locateAnchor follows lines added or removed above', () => {
  const anchor = createAnchor(side([1, FILE]), 4)!
  assert.deepEqual(locateAnchor(anchor, side([1, ['new1', 'new2', ...FILE]])), { line: 6, offset: 2, fuzz: 0 })
  assert.deepEqual(locateAnchor(anchor, side([1, FILE.slice(1)])), { line: 3, offset: -1, fuzz: 0 })
})

test('locateAnchor uses context to choose between duplicate lines', () => {
  const original = side([1, ['if (x) {', 'one()', '}', 'two()', '}', 'end']])
  const anchor = createAnchor(original, 5)!
  // Two lines added above move the old `}` at line 3 to line 5.
  const shifted = side([1, ['x', 'y', 'if (x) {', 'one()', '}', 'two()', '}', 'end']])
  assert.deepEqual(locateAnchor(anchor, shifted), { line: 7, offset: 2, fuzz: 0 })
})

test('locateAnchor applies fuzz when outer context changed', () => {
  const anchor = createAnchor(side([1, FILE]), 4)!
  const outerChanged = side([1, ['A', 'b', 'c', 'target', 'd', 'e', 'F']])
  assert.deepEqual(locateAnchor(anchor, outerChanged), { line: 4, offset: 0, fuzz: 1 })
  const twoChanged = side([1, ['A', 'B', 'c', 'target', 'd', 'E', 'F']])
  assert.deepEqual(locateAnchor(anchor, twoChanged), { line: 4, offset: 0, fuzz: 2 })
})

test('locateAnchor keeps a line when a line is inserted beside it', () => {
  const anchor = createAnchor(side([1, FILE]), 4)!
  const insertedAbove = side([1, ['a', 'b', 'c', 'new', 'target', 'd', 'e', 'f']])
  assert.deepEqual(locateAnchor(anchor, insertedAbove), { line: 5, offset: 1, fuzz: 3 })
})

test('locateAnchor keeps a line when a line is inserted below it', () => {
  const anchor = createAnchor(side([1, FILE]), 4)!
  const insertedBelow = side([1, ['a', 'b', 'c', 'target', 'new', 'd', 'e', 'f']])
  assert.deepEqual(locateAnchor(anchor, insertedBelow), { line: 4, offset: 0, fuzz: 3 })
})

test('locateAnchor keeps a line at a hunk edge when its one neighbour changes', () => {
  const anchor = createAnchor(side([10, ['target', 'd', 'e', 'f']]), 10)!
  assert.deepEqual(locateAnchor(anchor, side([10, ['target', 'D', 'e', 'f']])), { line: 10, offset: 0, fuzz: 3 })
  // Away from the hunk edge, a changed neighbour on each side detaches it.
  assert.equal(locateAnchor(anchor, side([8, ['x', 'y', 'target', 'D', 'e', 'f']])), null)
})

test('locateAnchor fails when the line or both nearest neighbours changed', () => {
  const anchor = createAnchor(side([1, FILE]), 4)!
  assert.equal(locateAnchor(anchor, side([1, ['a', 'b', 'c', 'changed', 'd', 'e', 'f']])), null)
  assert.equal(locateAnchor(anchor, side([1, ['a', 'b', 'C', 'target', 'D', 'e', 'f']])), null)
})

test('locateAnchor accepts a match at a hunk edge with unseen context', () => {
  const anchor = createAnchor(side([1, FILE]), 4)!
  // The hunk now starts or ends at the target; lines beyond it are outside the diff.
  assert.deepEqual(locateAnchor(anchor, side([4, FILE.slice(3)])), { line: 4, offset: 0, fuzz: 0 })
  assert.deepEqual(locateAnchor(anchor, side([1, FILE.slice(0, 4)])), { line: 4, offset: 0, fuzz: 0 })
})

test('locateAnchor breaks a distance tie toward the earlier line', () => {
  const anchor = createAnchor(side([5, ['target']]), 5)!
  assert.deepEqual(locateAnchor(anchor, side([3, ['target']], [7, ['target']])), { line: 3, offset: -2, fuzz: 0 })
})

test('locateAnchor prefers less fuzz over a nearer match', () => {
  const anchor = createAnchor(side([1, FILE]), 4)!
  const lines = side([1, ['A', 'b', 'c', 'target', 'd', 'e', 'f']], [20, FILE])
  assert.deepEqual(locateAnchor(anchor, lines), { line: 23, offset: 19, fuzz: 0 })
})
