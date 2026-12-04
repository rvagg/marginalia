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
  assert.deepEqual(broadcasts[0], { type: 'diff', diff: 'new', base: null })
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
  assert.deepEqual(broadcasts[0], { type: 'diff', diff: 'against staging', base: 'staging' })
})
