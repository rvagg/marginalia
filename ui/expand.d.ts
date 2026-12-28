import type { Anchor } from './anchor.js'

/** Inclusive, in the new file's line numbers. */
export type LineRange = [from: number, to: number]
export type Step = 'up' | 'down' | 'all'

export interface Gap {
  hunk: number
  from: number
  to: number | null
  steps: Step[]
}

interface CommentPoint {
  side: 'left' | 'right'
  anchor: Anchor
}

/** A comment's last line and, for a range, its first line and the text of them all. */
export interface CommentTarget extends CommentPoint {
  start?: CommentPoint
  code?: string
}

export function fileLines(text: string): string[]
export function lineTexts(lines: string[]): Map<number, string>
export function findLine(target: CommentPoint, texts: Map<number, string>): number | null
export function newBlobId(diff: string): string | null
export function fitsDiff(diff: string, lines: string[]): boolean
export function hiddenGaps(diff: string, total?: number | null): Gap[]
export function stepRange(gap: Gap, step: Step): LineRange
export function wholeFileRanges(diff: string, total: number): LineRange[]
export function commentRanges(diff: string, lines: string[], targets: CommentTarget[]): LineRange[]
export function expandDiff(diff: string, lines: string[], ranges: LineRange[]): string
export function cutDiff(diff: string | null, file: string, lines: string[], range: LineRange): string
export function moveRanges(ranges: LineRange[], before: string[], after: string[]): LineRange[]
