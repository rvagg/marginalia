import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { WebSocket } from 'ws'
import { getCurrentDiff } from './diff.js'
import { Review } from './review.js'
import { until, type Message } from './test-util/session.js'

/** A review of a new project with a.ts in its only commit, v1. */
async function newReview(t: TestContext) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'marginalia-review-')))
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir })
  const write = (text: string) => writeFile(join(dir, 'a.ts'), text)
  git('init', '-q')
  await write('one\n')
  git('add', '.')
  git('commit', '-q', '-m', 'add a')
  git('tag', 'v1')

  let activity = 0
  const review = new Review({ projectDir: dir, session: null, noteActivity: () => { activity++ } })
  t.after(async () => {
    review.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  })
  const first = await getCurrentDiff(dir)
  const open = () => { review.open({ ...first, projectDir: dir, base: undefined, reviewer: null, token: '', title: undefined }) }
  /** Open the review in a page, and return the messages it's sent, but for the pace of polling, which depends on the machine. */
  const openPage = () => {
    const sent: Message[] = []
    const send = (data: string) => {
      const message = JSON.parse(data) as Message
      if (message.type !== 'poll') sent.push(message)
    }
    review.clients.add({ OPEN: 1, readyState: 1, send, removeAllListeners() {}, close() {} } as unknown as WebSocket)
    return sent
  }
  open()
  return { review, open, openPage, write, activity: () => activity }
}

test('two reviews in one process have nothing to do with each other', async t => {
  const [a, b] = [await newReview(t), await newReview(t)]
  const [pageOfA, pageOfB] = [a.openPage(), b.openPage()]
  a.review.follow()
  b.review.follow()

  await a.write('1\n')
  await until('a has its edit', async () => pageOfA.length > 0)
  a.review.threads.open({ file: 'a.ts' }, { from: 'user', text: 'Why?', at: 1 })
  a.review.setTitle('A')
  a.review.close('to make way')
  assert.deepEqual(pageOfA.map(({ type }) => type), ['diff', 'title', 'stopped'])
  assert.deepEqual([pageOfB, b.review.threads.list(), b.review.title], [[], [], ''])
  // An edit keeps a review from being stopped as idle.
  assert.deepEqual([a.activity(), b.activity()], [1, 0])

  await b.write('uno\n')
  await until('b has its edit', async () => pageOfB.length > 0)
  assert.match(pageOfB[0]!.diff, /^\+uno$/m)
})

test('a base still being compared when its review closes stays out of the next', async t => {
  const { review, open, openPage } = await newReview(t)
  const compared = review.setBase('v1')
  review.close()
  open()
  const page = openPage()
  await compared
  assert.deepEqual([review.base, page], [undefined, []])
})
