import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DrawingBoard } from './drawings.js'

test('drawing a file again updates its drawing and opens a closed tab', () => {
  const board = new DrawingBoard()
  const first = board.show('/tmp/a.html', 'Path', '<p>1</p>')
  const other = board.show('/tmp/b.html', 'Files', '<p>2</p>')
  assert.notEqual(first.id, other.id)
  assert.equal(board.setClosed(first.id, true)?.closed, true)
  assert.equal(board.get(first.id)?.html, '<p>1</p>')

  const again = board.show('/tmp/a.html', 'New path', '<p>3</p>')
  assert.deepEqual([again.id, again.title, again.closed], [first.id, 'New path', false])
  assert.ok(again.version > other.version)
  assert.deepEqual(board.list().map(({ title }) => title), ['New path', 'Files'])
})

test('a wait takes the report on its own version, or gives up', async () => {
  const board = new DrawingBoard()
  const drawn = board.drawn(2, 5000)
  board.report(1, { width: 1, problems: ['stale'] })
  board.report(2, { width: 800, problems: [] })
  board.report(2, { width: 390, problems: ['from a second page'] })
  assert.deepEqual(await drawn, { width: 800, problems: [] })
  assert.equal(await board.drawn(3, 1), undefined)
})
