import { isDeepStrictEqual } from 'node:util'
import type { CommentMailbox } from './comments.js'

// An agent that's free answers well within this, if only to say it's looking.
const PICKUP_MS = 30_000

/** What the page tells the reviewer about whether comments reach the agent. */
export interface Pickup {
  /** Whether the agent sees comments only when the reviewer asks it to check. */
  ask: boolean
  /** The threads with a comment the agent has had a while and shown no sign of having. */
  unseen: string[]
}

export interface PickupWatch {
  /** Says whether the agent has to be asked, as far as its client shows. */
  setAsk: (ask: boolean) => void
}

/** Follows the mailbox, and calls onChange whenever there's something new to tell the reviewer. */
export function watchPickup(mailbox: CommentMailbox, onChange: (pickup: Pickup) => void): PickupWatch {
  let ask = false
  let told: Pickup = { ask: false, unseen: [] }
  let timer: NodeJS.Timeout | undefined
  const check = () => {
    clearTimeout(timer)
    const due = Date.now() - PICKUP_MS
    const comments = mailbox.unseen
    const next = comments.find(({ at }) => at > due)
    if (next) timer = setTimeout(check, next.at - due).unref()
    const pickup = {
      // A command that waits for comments is told of them, whatever the client.
      ask: ask && !mailbox.waitedOn,
      unseen: [...new Set(comments.filter(({ at }) => at <= due).map(({ thread }) => thread))]
    }
    if (isDeepStrictEqual(pickup, told)) return
    told = pickup
    onChange(pickup)
  }
  mailbox.onChange = check
  return { setAsk: value => { ask = value; check() } }
}
