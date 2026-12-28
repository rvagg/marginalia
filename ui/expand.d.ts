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

/** A line as the diff shows it. */
export interface FileRow {
  /** L and its old number for a deleted line, R and its new number for any other. */
  name: string
  /** Its number in the old version, null for an added line. */
  left: number | null
  /** Its number in the new version, null for a deleted line. */
  right: number | null
  /** The line of the new version it shows with: its own or, for a deleted line, the one below. */
  at: number
  text: string
}

/** A file's rows, and line number to text for each side. */
export interface FileRows {
  rows: FileRow[]
  left: Map<number, string>
  right: Map<number, string>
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
export function fileRows(diff: string | null, lines: string[]): FileRows
export function findRows(target: CommentTarget, file: FileRows): FileRow[] | null
export function textOf(rows: FileRow[]): string
export function newBlobId(diff: string): string | null
export function fitsDiff(diff: string, lines: string[]): boolean
export function hiddenGaps(diff: string, total?: number | null): Gap[]
export function stepRange(gap: Gap, step: Step): LineRange
export function wholeFileRanges(diff: string, total: number): LineRange[]
export function commentRanges(diff: string, lines: string[], targets: CommentTarget[]): LineRange[]
export function expandDiff(diff: string, lines: string[], ranges: LineRange[]): string
export function cutDiff(diff: string | null, file: string, lines: string[], range: LineRange): string
export function moveRanges(ranges: LineRange[], before: string[], after: string[]): LineRange[]
