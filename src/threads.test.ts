import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ThreadLog, type Thread } from './threads.js'

test('ThreadLog keeps threads in the order they were opened', () => {
  const log = new ThreadLog()
  log.open({ dir: '/project', file: 'a.js', side: 'right', anchor: { line: 3 } }, { from: 'user', text: 'first', at: 1 })
  log.open({ dir: '/project', file: null }, { from: 'assistant', text: 'general', at: 2, name: 'claude' })
  assert.deepEqual(log.list(), [
    { id: 't_1', dir: '/project', file: 'a.js', side: 'right', anchor: { line: 3 }, resolved: false, messages: [{ from: 'user', text: 'first', at: 1 }] },
    { id: 't_2', dir: '/project', file: null, resolved: false, messages: [{ from: 'assistant', text: 'general', at: 2, name: 'claude' }] }
  ])
})

test('ThreadLog gives no id twice, even once cleared', () => {
  const log = new ThreadLog()
  const open = () => log.open({ dir: '/project', file: null }, { from: 'user', text: 'x', at: 1 }).id
  assert.deepEqual([open(), open()], ['t_1', 't_2'])
  log.clear()
  assert.equal(open(), 't_3')
})

test('ThreadLog reopens a resolved thread on any new message', () => {
  const log = new ThreadLog()
  log.open({ dir: '/project', file: 'a.js' }, { from: 'user', text: 'question', at: 1 })
  assert.equal(log.setResolved('t_1', true)?.resolved, true)
  const thread = log.add('t_1', { from: 'assistant', text: 'answer', at: 2, name: 'claude' })
  assert.equal(thread?.resolved, false)
  assert.deepEqual(thread?.messages.at(-1), { from: 'assistant', text: 'answer', at: 2, name: 'claude' })
})

test('ThreadLog ignores unknown threads', () => {
  const log = new ThreadLog()
  assert.equal(log.add('t_9', { from: 'user', text: 'x', at: 1 }), undefined)
  assert.equal(log.setResolved('t_9', true), undefined)
  assert.deepEqual(log.list(), [])
})

test('ThreadLog links a drawing once for each time the reviewer writes', () => {
  const log = new ThreadLog()
  const link = (id: string, at: number) => log.addDrawing('t_1', { from: 'assistant', text: '', at, drawing: { id, title: id } })
  log.open({ dir: '/project', file: 'a.js' }, { from: 'user', text: 'Draw it?', at: 1 })
  assert.equal(link('d_1', 2)?.messages.length, 2)
  log.add('t_1', { from: 'assistant', text: 'Drawn.', at: 3 })
  assert.equal(link('d_1', 4), undefined)
  assert.equal(link('d_2', 5)?.messages.length, 4)
  log.add('t_1', { from: 'user', text: 'Add the cache', at: 6 })
  assert.equal(link('d_1', 7)?.messages.length, 6)
  assert.equal(log.addDrawing('t_9', { from: 'assistant', text: '', at: 8, drawing: { id: 'd_1', title: 'x' } }), undefined)
})

test('ThreadLog lists what was put away by commit, latest first, and a message puts it back', () => {
  const log = new ThreadLog()
  const [older, newer] = [{ hash: 'a1', subject: 'older', at: 1 }, { hash: 'b2', subject: 'newer', at: 2 }]
  for (const earlier of [older, newer, older, undefined, { ...newer, back: true as const }]) {
    log.open({ dir: '/project', file: null }, { from: 'user', text: 'x', at: 1 }).earlier = earlier
  }
  assert.deepEqual(log.list().map(({ id }) => id), ['t_4', 't_5'])
  assert.deepEqual(log.earlier(), [{ ...newer, threads: ['t_2'] }, { ...older, threads: ['t_1', 't_3'] }])
  assert.deepEqual(log.putAwayWith('a1').map(({ id }) => id), ['t_1', 't_3'])

  log.add('t_1', { from: 'assistant', text: 'y', at: 2 })
  assert.equal(log.bringBack('t_2')?.id, 't_2')
  assert.equal(log.bringBack('t_4'), undefined)
  assert.deepEqual(log.list().map(({ id }) => id), ['t_1', 't_2', 't_4', 't_5'])
  assert.deepEqual(log.earlier(), [{ ...older, threads: ['t_3'] }])
})

test('ThreadLog gives each thread that was left once, until there is more in it', () => {
  const log = new ThreadLog()
  const earlier = { hash: 'abc', subject: 'change', at: 1 }
  const threads = ['shown', 'left', 'resolved', 'back'].map(text => log.open({ dir: '/project', file: null }, { from: 'assistant', text, at: 1 }))
  const [, left, resolved, back] = threads as [Thread, Thread, Thread, Thread]
  for (const thread of [left, resolved]) thread.earlier = earlier
  back.earlier = { ...earlier, back: true }
  log.setResolved(resolved.id, true)
  assert.deepEqual(log.takeLeft(), [left])
  assert.deepEqual(log.takeLeft(), [])
  // As when the commit is amended.
  left.earlier = { ...earlier, hash: 'def' }
  assert.deepEqual(log.takeLeft(), [])
  log.add(left.id, { from: 'assistant', text: 'more', at: 2 })
  assert.deepEqual(log.takeLeft(), [])
  left.earlier = earlier
  assert.deepEqual(log.takeLeft(), [left])
})

test("ThreadLog doesn't give a thread that the reviewer had the last word in", () => {
  const log = new ThreadLog()
  const thread = log.open({ dir: '/project', file: null }, { from: 'user', text: 'never mind', at: 1 })
  log.setResolved(thread.id, true)
  thread.earlier = { hash: 'abc', subject: 'change', at: 1 }
  // From a page that hasn't heard that it was put away.
  log.setResolved(thread.id, false)
  assert.deepEqual(log.takeLeft(), [])
})
