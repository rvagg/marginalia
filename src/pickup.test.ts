import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CommentMailbox } from './comments.js'
import { watchPickup, type Pickup } from './pickup.js'

function setup() {
  const mailbox = new CommentMailbox()
  const told: Pickup[] = []
  const { setAsk } = watchPickup(mailbox, pickup => { told.push(pickup) })
  const add = (thread_id: string) => { mailbox.add({ content: 'Why?', meta: { thread_id } }) }
  return { mailbox, told, setAsk, add, unseen: () => told.at(-1)?.unseen ?? [] }
}

test('a comment the agent shows no sign of having is reported after 30 seconds, until it does', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const { mailbox, told, add, unseen } = setup()
  add('t_1')
  t.mock.timers.tick(20_000)
  add('t_2')
  t.mock.timers.tick(9_999)
  assert.deepEqual(told, [])
  t.mock.timers.tick(1)
  assert.deepEqual(unseen(), ['t_1'])
  t.mock.timers.tick(20_000)
  assert.deepEqual(unseen(), ['t_1', 't_2'])

  mailbox.acknowledgeThrough('t_1', 1)
  assert.deepEqual(unseen(), ['t_2'])
  mailbox.drain()
  assert.deepEqual(unseen(), [])

  add('t_3')
  t.mock.timers.tick(30_000)
  assert.deepEqual(unseen(), ['t_3'])
  mailbox.read()
  assert.deepEqual(unseen(), [])

  add('t_4')
  t.mock.timers.tick(30_000)
  mailbox.clear()
  assert.deepEqual(unseen(), [])
  const count = told.length
  t.mock.timers.tick(60_000)
  assert.equal(told.length, count)
})

test('a comment given to a waiting command is seen once the agent answers any it came with, or waits for the next', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const { mailbox, add, unseen } = setup()
  for (const id of ['t_1', 't_2', 't_3']) add(id)
  mailbox.wait(0, () => {})
  t.mock.timers.tick(30_000)
  // The command may have died with its answer.
  assert.deepEqual(unseen(), ['t_1', 't_2', 't_3'])
  mailbox.acknowledgeThrough('t_1', 1)
  assert.deepEqual(unseen(), [])

  mailbox.wait(3, () => {})
  add('t_4')
  t.mock.timers.tick(30_000)
  assert.deepEqual(unseen(), ['t_4'])
  mailbox.wait(4, () => {})
  assert.deepEqual(unseen(), [])
})

test('a reply shows that earlier comments arrived, but not later ones', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const { mailbox, add, unseen } = setup()
  for (const id of ['t_1', 't_2', 't_3']) add(id)
  t.mock.timers.tick(30_000)
  mailbox.acknowledgeThrough('t_2', 2)
  assert.deepEqual(unseen(), ['t_3'])
  // An agent's number can't vouch for a comment that hasn't been made.
  mailbox.wait(99, () => {})()
  add('t_4')
  t.mock.timers.tick(30_000)
  assert.deepEqual(unseen(), ['t_4'])
})

test('the reviewer has to ask until the agent subscribes or waits with a command', () => {
  const { mailbox, told, setAsk } = setup()
  setAsk(true)
  setAsk(true)
  setAsk(false)
  setAsk(true)
  assert.deepEqual(told.map(({ ask }) => ask), [true, false, true])
  const stop = mailbox.wait(0, () => {})
  stop()
  assert.equal(told.at(-1)?.ask, false)
})
