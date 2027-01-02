import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readCode } from './code.js'
import { DrawingBoard } from './drawings.js'

test('drawing a file again updates its drawing and opens a closed tab', () => {
  const board = new DrawingBoard()
  const first = board.show('/project', '/tmp/a.html', 'Path', '<p>1</p>')
  const other = board.show('/project', '/tmp/b.html', 'Files', '<p>2</p>')
  assert.notEqual(first.id, other.id)
  assert.equal(board.setClosed(first.id, true)?.closed, true)
  assert.equal(board.get(first.id)?.html, '<p>1</p>')

  const again = board.show('/project', '/tmp/a.html', 'New path', '<p>3</p>')
  assert.deepEqual([again.id, again.title, again.closed], [first.id, 'New path', false])
  assert.ok(again.version > other.version)
  assert.deepEqual(board.list().map(({ title }) => title), ['New path', 'Files'])
})

test('a file drawn for another folder is another drawing', () => {
  const board = new DrawingBoard()
  const ours = board.show('/ours', '/tmp/flow.html', 'Flow', '<p>ours</p>')
  const theirs = board.show('/theirs', '/tmp/flow.html', 'Flow', '<p>theirs</p>')
  assert.notEqual(theirs.id, ours.id)
  assert.deepEqual(board.list(), [ours, theirs])
  assert.equal(board.of('/ours', '/tmp/flow.html'), ours)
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

test('a board follows the code in its drawings, but for one drawn again meanwhile', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-board-'))
  try {
    await writeFile(join(dir, 'a.ts'), 'one\n')
    const board = new DrawingBoard()
    const draw = async () => board.show(dir, '/tmp/a.html', 'Code', '', await readCode(dir, '<p data-code="a.ts"></p>'))
    const drawing = await draw()
    board.show(dir, '/tmp/b.html', 'No code', '<p>1</p>')
    assert.deepEqual(await board.follow(dir), {})

    await writeFile(join(dir, 'a.ts'), 'zero\none\n')
    const changes = await board.follow(dir)
    assert.deepEqual([Object.keys(changes), changes[drawing.id]?.version], [[drawing.id], drawing.version])
    board.update(changes)
    assert.equal(board.get(drawing.id)?.code.sources['a.ts']?.text, 'zero\none\n')
    assert.deepEqual(await board.follow(dir), {})

    await writeFile(join(dir, 'a.ts'), 'two\n')
    const late = await board.follow(dir)
    await writeFile(join(dir, 'a.ts'), 'three\n')
    await draw()
    board.update(late)
    assert.equal(board.get(drawing.id)?.code.sources['a.ts']?.text, 'three\n')
  } finally {
    await rm(dir, { recursive: true })
  }
})
