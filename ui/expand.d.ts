/** Inclusive, in the new file's line numbers. */
export type LineRange = [from: number, to: number]
export type Step = 'up' | 'down' | 'all'

export interface Gap {
  hunk: number
  from: number
  to: number | null
  steps: Step[]
}

export function fileLines(text: string): string[]
export function newBlobId(diff: string): string | null
export function fitsDiff(diff: string, lines: string[]): boolean
export function hiddenGaps(diff: string, total?: number | null): Gap[]
export function stepRange(gap: Gap, step: Step): LineRange
export function wholeFileRanges(diff: string, total: number): LineRange[]
export function expandDiff(diff: string, lines: string[], ranges: LineRange[]): string
export function moveRanges(ranges: LineRange[], before: string[], after: string[]): LineRange[]
