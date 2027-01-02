import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDiffPoller } from './poller.js'

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition')
    await delay(5)
  }
}

test('diff poller does not run without clients', async () => {
  let calls = 0
  const poller = createDiffPoller({
    intervalMs: 5,
    getProjectDir: () => '.',
    getBase: () => undefined,
    getCurrentDiff: async () => {
      calls++
      return { diff: '', from: '' }
    },
    getLastDiff: () => ({ diff: '', from: '' }),
    setLastDiff: () => {},
    hasClients: () => false,
    broadcast: () => {}
  })

  poller.start()
  await delay(30)
  poller.stop()

  assert.equal(calls, 0)
})

test('diff poller waits for a slow poll before scheduling another', async () => {
  let inFlight = 0
  let maxInFlight = 0
  let calls = 0

  const poller = createDiffPoller({
    intervalMs: 5,
    getProjectDir: () => '.',
    getBase: () => undefined,
    getCurrentDiff: async () => {
      calls++
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await delay(25)
      inFlight--
      return { diff: '', from: '' }
    },
    getLastDiff: () => ({ diff: '', from: '' }),
    setLastDiff: () => {},
    hasClients: () => true,
    broadcast: () => {}
  })

  poller.start()
  await delay(80)
  poller.stop()

  assert.equal(maxInFlight, 1)
  assert.ok(calls <= 3, `expected at most 3 polls, got ${calls}`)
})

test('diff poller broadcasts changed diffs', async () => {
  let lastDiff = { diff: 'old', from: 'a' }
  const broadcasts: Array<Record<string, unknown>> = []

  const poller = createDiffPoller({
    intervalMs: 5,
    getProjectDir: () => '.',
    getBase: () => undefined,
    getCurrentDiff: async () => ({ diff: 'new', from: 'a' }),
    getLastDiff: () => lastDiff,
    setLastDiff: (result) => { lastDiff = result },
    hasClients: () => true,
    broadcast: (msg) => { broadcasts.push(msg) }
  })

  poller.start()
  await waitFor(() => broadcasts.length > 0)
  poller.stop()

  assert.equal(lastDiff.diff, 'new')
  assert.deepEqual(broadcasts[0], { type: 'diff', diff: 'new', from: 'a', base: null })
})

test('diff poller broadcasts a new starting commit under the same diff', async () => {
  let lastDiff = { diff: 'same', from: 'a' }
  const broadcasts: Array<Record<string, unknown>> = []

  const poller = createDiffPoller({
    intervalMs: 5,
    getProjectDir: () => '.',
    getBase: () => 'main',
    getCurrentDiff: async () => ({ diff: 'same', from: 'b' }),
    getLastDiff: () => lastDiff,
    setLastDiff: (result) => { lastDiff = result },
    hasClients: () => true,
    broadcast: (msg) => { broadcasts.push(msg) }
  })

  poller.start()
  await waitFor(() => broadcasts.length > 0)
  await delay(30)
  poller.stop()

  assert.deepEqual(broadcasts, [{ type: 'diff', diff: 'same', from: 'b', base: 'main' }])
})

test('diff poller drops a diff computed against a replaced base', async () => {
  let base: string | undefined = 'main'
  let lastDiff = { diff: '', from: '' }
  const broadcasts: Array<Record<string, unknown>> = []

  const poller = createDiffPoller({
    intervalMs: 5,
    getProjectDir: () => '.',
    getBase: () => base,
    getCurrentDiff: async (_dir, polledBase) => {
      if (polledBase === 'main') base = 'staging'
      return { diff: `against ${polledBase}`, from: `${polledBase}-sha` }
    },
    getLastDiff: () => lastDiff,
    setLastDiff: (result) => { lastDiff = result },
    hasClients: () => true,
    broadcast: (msg) => { broadcasts.push(msg) }
  })

  poller.start()
  await waitFor(() => broadcasts.length > 0)
  poller.stop()

  assert.deepEqual(lastDiff, { diff: 'against staging', from: 'staging-sha' })
  assert.deepEqual(broadcasts[0], { type: 'diff', diff: 'against staging', from: 'staging-sha', base: 'staging' })
})

// A poller whose diffs take `costMs` on a fake clock, with pace steps small enough to wait for in real time.
function pacedPoller(over: Partial<Parameters<typeof createDiffPoller>[0]> & { costMs: () => number, fail?: () => string | null }) {
  let clock = 0
  const statuses: Array<{ everyMs: number, error: string | null }> = []
  const logs: string[] = []
  let calls = 0
  const poller = createDiffPoller({
    intervalMs: 5,
    paceStepsMs: [10, 20, 40],
    getProjectDir: () => '.',
    getBase: () => undefined,
    getCurrentDiff: async () => {
      calls++
      clock += over.costMs()
      const error = over.fail?.()
      if (error) throw new Error(error)
      return { diff: '', from: '' }
    },
    getLastDiff: () => ({ diff: '', from: '' }),
    setLastDiff: () => {},
    hasClients: () => true,
    broadcast: () => {},
    log: msg => { logs.push(msg) },
    onStatus: status => { statuses.push(status) },
    now: () => clock,
    ...over
  })
  return { poller, statuses, logs, calls: () => calls }
}

test('a slow diff steps the pace, and jitter within a step reports nothing', async () => {
  const costs = [1, 4, 5, 6, 5, 4, 6]
  let i = 0
  const { poller, statuses, logs, calls } = pacedPoller({ costMs: () => costs[Math.min(i++, costs.length - 1)]! })
  poller.start()
  await waitFor(() => calls() >= 7)
  poller.stop()
  // 1ms fits the fastest pace; 4 to 6ms all wait for the 20ms step (12 to 18ms targets).
  assert.deepEqual(statuses, [{ everyMs: 20, error: null }])
  assert.deepEqual(logs, ['marginalia: diff took 0.0s, polling every 0.0s\n'])
})

test('one slow diff among quick ones leaves the pace as it was', async () => {
  const costs = [0, 1000, 0, 0]
  let i = 0
  const { poller, statuses, calls } = pacedPoller({ costMs: () => costs[i++] ?? 0 })
  poller.start()
  await waitFor(() => calls() >= 5)
  poller.stop()
  assert.deepEqual(statuses, [])
})

test('a slow diff is capped at the last step', async () => {
  const { poller, statuses, calls } = pacedPoller({ costMs: () => 1000 })
  poller.start()
  await waitFor(() => calls() >= 1 && statuses.length > 0)
  poller.stop()
  assert.deepEqual(statuses, [{ everyMs: 40, error: null }])
})

test('an error is reported once until it clears, whatever temporary index it names', async () => {
  let n = 0
  let failing = true
  const { poller, statuses, logs, calls } = pacedPoller({
    costMs: () => 0,
    fail: () => failing ? `fatal: Unable to create '/tmp/marginalia-${++n}abc/index.lock': File exists.\nmore detail` : null
  })
  poller.start()
  await waitFor(() => calls() >= 3)
  failing = false
  await waitFor(() => statuses.length >= 2)
  poller.stop()
  assert.deepEqual(statuses, [
    { everyMs: 5, error: "fatal: Unable to create '<temporary index>': File exists." },
    { everyMs: 5, error: null }
  ])
  assert.equal(logs.length, 1)
})

test('a poll against a replaced base reports neither its error nor its pace', async () => {
  let base: string | undefined = 'main'
  const { poller, statuses, calls } = pacedPoller({
    getBase: () => base,
    costMs: () => 1000,
    fail: () => {
      if (base !== 'main') return null
      base = 'closer'
      return 'the diff is larger than 10 MB'
    }
  })
  poller.start()
  await waitFor(() => calls() >= 2 && statuses.length >= 1)
  poller.stop()
  assert.deepEqual(statuses, [{ everyMs: 40, error: null }])
})

test('without a browser the poller checks at the fastest pace, and kick polls at once', async () => {
  let clients = false
  const { poller, calls } = pacedPoller({ costMs: () => 1000, hasClients: () => clients })
  poller.start()
  await delay(20)
  assert.equal(calls(), 0)
  clients = true
  // The fastest pace (5ms), not the stretched one, finds the new browser.
  await waitFor(() => calls() === 1, 50)
  // Now paced at 40ms; a kick doesn't wait for it.
  await delay(5)
  poller.kick()
  await waitFor(() => calls() === 2, 30)
  poller.stop()
})

test('refresh waits for a poll that starts after it', async () => {
  let file = 'old'
  let last = { diff: '', from: '' }
  const poller = createDiffPoller({
    intervalMs: 5,
    getProjectDir: () => '.',
    getBase: () => undefined,
    getCurrentDiff: async () => {
      const diff = file
      await delay(20)
      return { diff, from: '' }
    },
    getLastDiff: () => last,
    setLastDiff: result => { last = result },
    hasClients: () => true,
    broadcast: () => {}
  })
  poller.start()
  // A poll is under way, and has read the file already.
  await delay(15)
  file = 'edited'
  await poller.refresh(1000)
  assert.equal(last.diff, 'edited')

  file = 'edited again'
  await poller.refresh(1)
  assert.equal(last.diff, 'edited', 'gives up on a slow diff')

  const pending = poller.refresh(1000)
  poller.stop()
  await pending
  await poller.refresh(1000)
})

test('refresh does not wait for a browser', async () => {
  const { poller, calls } = pacedPoller({ costMs: () => 0, hasClients: () => false })
  poller.start()
  await poller.refresh(1000)
  poller.stop()
  assert.equal(calls(), 0)
})
