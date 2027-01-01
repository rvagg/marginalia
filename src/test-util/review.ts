import type { WebSocket } from 'ws'
import type { LiveDiff } from '../live-diff.js'
import { Review } from '../review.js'
import type { Message } from './session.js'

type Opening = Parameters<Review['open']>[0]

interface ReviewOptions extends Partial<Opening> {
  session?: string | null
  noteActivity?: () => void
}

/** A review that's open, on no changes unless it's given a diff. */
export function openReview({ session = null, noteActivity = () => {}, ...opening }: ReviewOptions = {}): Review {
  const review = new Review({ session, noteActivity })
  review.open({ projectDir: '.', base: undefined, diff: '', from: '', reviewer: null, token: '', title: undefined, ...opening })
  return review
}

/** The diff of a review's only folder. */
export const onlyDiff = (review: Review): LiveDiff => review.diffs.values().next().value!

/** Open the review in a page, and return the messages it's sent. Leaves out the two on the state of things, polling and pickup, which come whenever that changes. */
export function openPage(review: Review): Message[] {
  const sent: Message[] = []
  const send = (data: string) => {
    const message = JSON.parse(data) as Message
    if (message.type !== 'poll' && message.type !== 'pickup') sent.push(message)
  }
  review.clients.add({ OPEN: 1, readyState: 1, send, removeAllListeners() {}, close() {} } as unknown as WebSocket)
  return sent
}
