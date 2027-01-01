import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatDuration, parseDuration, watchIdle, type Clock } from './idle-stop.js'

test('durations parse from a number and a unit', () => {
  assert.equal(parseDuration('90s'), 90_000)
  assert.equal(parseDuration('30m'), 1_800_000)
  assert.equal(parseDuration(' 12h '), 43_200_000)
  assert.equal(parseDuration('2d'), 172_800_000)
  for (const bad of ['', '12', '12 hours', '0h', '1.5h', '-1h', 'h', '12H']) {
    assert.equal(parseDuration(bad), undefined, bad)
  }
})

test('durations format in their largest whole unit', () => {
  assert.equal(formatDuration(43_200_000), '12 hours')
  assert.equal(formatDuration(86_400_000), '1 day')
  assert.equal(formatDuration(90_000), '90 seconds')
  assert.equal(formatDuration(5_400_000), '90 minutes')
})

function fakeClock() {
  let now = 0
  const timers = new Map<number, { at: number, fn: () => void }>()
  let next = 0
  const clock: Clock = {
    now: () => now,
    setTimeout: (fn, ms) => { timers.set(++next, { at: now + ms, fn }); return next },
    clearTimeout: id => { timers.delete(id as number) }
  }
  const advance = (ms: number) => {
    const end = now + ms
    for (;;) {
      const due = [...timers].filter(([, t]) => t.at <= end).sort(([, a], [, b]) => a.at - b.at)[0]
      if (!due) break
      timers.delete(due[0])
      now = due[1].at
      due[1].fn()
    }
    now = end
  }
  return { clock, advance, pending: () => timers.size }
}

test('the watch fires once after a quiet stretch, and each touch restarts it', () => {
  const { clock, advance } = fakeClock()
  let fired = 0
  const watch = watchIdle(10_000, () => { fired++ }, { clock })
  advance(9_000)
  watch.touch()
  advance(9_000)
  assert.equal(fired, 0)
  advance(1_000)
  assert.equal(fired, 1)
  advance(100_000)
  assert.equal(fired, 1)
})

test('a cancelled watch never fires', () => {
  const { clock, advance, pending } = fakeClock()
  let fired = 0
  watchIdle(10_000, () => { fired++ }, { clock }).cancel()
  advance(20_000)
  assert.equal(fired, 0)
  assert.equal(pending(), 0)
})

test('a wait longer than one timer allows is made of several', () => {
  const { clock, advance } = fakeClock()
  let fired = 0
  watchIdle(30 * 86_400_000, () => { fired++ }, { clock })
  advance(29 * 86_400_000)
  assert.equal(fired, 0)
  advance(86_400_000)
  assert.equal(fired, 1)
})

test('activity while the watch waits its turn puts it off, and cancelling it then still counts', async () => {
  const { clock, advance } = fakeClock()
  const waiting: (() => Promise<void>)[] = []
  let fired = 0
  const watch = () => watchIdle(10_000, () => { fired++ }, { clock, inTurn: async task => { waiting.push(task) } })
  const takeTurn = () => waiting.shift()!()
  const { touch } = watch()
  advance(12_000)
  touch()
  advance(1_000)
  await takeTurn()
  advance(8_000)
  assert.deepEqual([fired, waiting.length], [0, 0])
  advance(1_000)
  await takeTurn()
  assert.equal(fired, 1)

  const { cancel } = watch()
  advance(10_000)
  cancel()
  await takeTurn()
  assert.equal(fired, 1)
})
