import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { currentBranch, getCurrentDiff } from './diff.js'
import { Shelf } from './earlier.js'
import { onlyDiff, openPage, openReview } from './test-util/review.js'
import { until } from './test-util/session.js'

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
  const opening = { ...await getCurrentDiff(dir), branch: await currentBranch(dir), projectDir: dir, base: undefined, reviewer: null, token: '', title: undefined }
  const review = openReview({ ...opening, noteActivity: () => { activity++ } })
  t.after(async () => {
    review.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  })
  return { review, opening, reopen: () => { review.open(opening) }, write, activity: () => activity }
}

test('two reviews in one process have nothing to do with each other', async t => {
  const [a, b] = [await newReview(t), await newReview(t)]
  const [pageOfA, pageOfB] = [openPage(a.review), openPage(b.review)]
  onlyDiff(a.review).follow()
  onlyDiff(b.review).follow()

  await a.write('1\n')
  await until('a has its edit', async () => pageOfA.length > 0)
  a.review.threads.open({ dir: '.', file: 'a.ts' }, { from: 'user', text: 'Why?', at: 1 })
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
  const { review, reopen, write } = await newReview(t)
  const place = t.mock.method(Shelf.prototype, 'place')
  const compared = onlyDiff(review).setBase('v1')
  review.close()
  reopen()
  const page = openPage(review)
  await compared
  assert.deepEqual([onlyDiff(review).base, page], [undefined, []])
  // The next review's threads have nothing to do with this diff, even if it closes as late as when drawings are brought up to date.
  await write('1\n')
  t.mock.method(review.drawings, 'follow', async () => {
    review.close()
    reopen()
    return {}
  })
  await onlyDiff(review).setBase('v1')
  assert.equal(place.mock.callCount(), 0)
  assert.deepEqual([onlyDiff(review).base, page], [undefined, []])
})

test('a review opened twice in a row shows only the second diff', async t => {
  const [a, b] = [await newReview(t), await newReview(t)]
  const first = onlyDiff(a.review)
  t.after(() => { first.close() })
  first.follow()
  a.review.open(b.opening)
  onlyDiff(a.review).follow()
  const page = openPage(a.review)
  await a.write('from the first\n')
  // Had the first gone on, this would have it look at once.
  await first.refresh()
  await b.write('from the second\n')
  await until('the page has the edit', async () => page.length > 0)
  assert.deepEqual(page.map(({ diff }) => diff.match(/^\+from.*$/m)?.[0]), ['+from the second'])
})
