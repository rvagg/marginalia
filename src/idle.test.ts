import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describeIdle } from './idle.js'

const MIN = 60_000

test('a fresh process suggests the client restarted it', () => {
  assert.equal(describeIdle({ processStartedAt: 0 }, 12 * MIN),
    "marginalia is not running. This server process started 12 minutes ago and hasn't run a review; " +
    'if one was running before then, the client restarted the server. Call start to begin one.')
})

test('a stopped review and a failed start say what happened and when', () => {
  assert.equal(describeIdle({ processStartedAt: 0, stopped: { dir: '/repo', at: 0 } }, 3 * 60 * MIN),
    'marginalia is not running: the review of /repo stopped 3 hours ago. Call start to begin a review.')
  assert.equal(describeIdle({ processStartedAt: 0, failedStart: { error: 'the diff is larger than 10 MB', at: 0 } }, 30_000),
    'marginalia is not running: the last start failed just now: the diff is larger than 10 MB. Call start to begin a review.')
  assert.match(describeIdle({ processStartedAt: 0, stopped: { dir: '/repo', at: 0 }, failedStart: { error: 'x', at: 0 } }, 3 * 24 * 60 * MIN),
    /failed 3 days ago: x; the review of \/repo stopped 3 days ago\./)
  assert.match(describeIdle({ processStartedAt: 0, stopped: { dir: '/r', at: 0 } }, MIN), /stopped 1 minute ago/)
  assert.equal(describeIdle({ processStartedAt: 0, stopped: { dir: '/r', at: 0, why: 'after 12 hours without activity' } }, 2 * 60 * MIN),
    'marginalia is not running: the review of /r stopped 2 hours ago after 12 hours without activity. Call start to begin a review.')
})
