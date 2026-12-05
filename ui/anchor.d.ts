export interface Anchor {
  line: number
  text: string
  /** Up to three contiguous lines above, nearest first. */
  before: string[]
  /** Up to three contiguous lines below, nearest first. */
  after: string[]
}

export function createAnchor(lines: Map<number, string>, line: number): Anchor | null

export function locateAnchor(anchor: Anchor, lines: Map<number, string>): { line: number, offset: number, fuzz: number } | null
