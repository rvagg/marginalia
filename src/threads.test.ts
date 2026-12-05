import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ThreadLog } from './threads.js'

test('ThreadLog keeps threads in the order they were opened', () => {
  const log = new ThreadLog()
  log.open({ id: 't_1', file: 'a.js', side: 'right', anchor: { line: 3 } }, 'first', 1)
  log.open({ id: 't_2', file: null }, 'general', 2)
  assert.deepEqual(log.list(), [
    { id: 't_1', file: 'a.js', side: 'right', anchor: { line: 3 }, resolved: false, messages: [{ from: 'user', text: 'first', at: 1 }] },
    { id: 't_2', file: null, resolved: false, messages: [{ from: 'user', text: 'general', at: 2 }] }
  ])
})

test('ThreadLog reopens a resolved thread on any new message', () => {
  const log = new ThreadLog()
  log.open({ id: 't_1', file: 'a.js' }, 'question', 1)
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
