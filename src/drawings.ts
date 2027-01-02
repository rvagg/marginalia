import { isDeepStrictEqual } from 'node:util'
import { followCode, type DrawingCode } from './code.js'

export interface Drawing {
  id: string
  title: string
  /** The folder its code is from. */
  dir: string
  /** Where the agent keeps it. Drawing the same file again for the same folder updates the drawing. */
  file: string
  html: string
  code: DrawingCode
  /** Unique across the review's drawings, and higher for a later one. */
  version: number
  /** Whether the reviewer closed its tab. A thread that links to it can open it again. */
  closed: boolean
}

/** The code of the drawings whose code has changed, by id, and the version of each that it's for. */
export type CodeChanges = Record<string, { version: number, code: DrawingCode }>

/** What a page found when it drew a version. */
export interface DrawingReport {
  /** The width it was drawn at, in CSS pixels. */
  width: number
  problems: string[]
}

/** Every drawing the agent has made in this review. */
export class DrawingBoard {
  #drawings = new Map<string, Drawing>()
  // Each drawing's code as it was drawn, which its excerpts are followed from.
  #drawnCode = new Map<string, DrawingCode>()
  #lastId = 0
  #lastVersion = 0
  #waits = new Map<number, (report: DrawingReport) => void>()

  show(dir: string, file: string, title: string, html: string, code: DrawingCode = { excerpts: {}, sources: {} }): Drawing {
    const shown = this.of(dir, file)
    const drawing = { id: shown?.id ?? `d_${++this.#lastId}`, title, dir, file, html, code, version: ++this.#lastVersion, closed: false }
    this.#drawings.set(drawing.id, drawing)
    this.#drawnCode.set(drawing.id, code)
    return drawing
  }

  /** Read the code that has changed in a folder since it was last read, in every drawing of it or only some. */
  async follow(dir: string, ids = this.list().filter(drawing => drawing.dir === dir).map(({ id }) => id)): Promise<CodeChanges> {
    const changes: CodeChanges = {}
    for (const id of ids) {
      const [drawing, drawn] = [this.#drawings.get(id), this.#drawnCode.get(id)]
      if (!drawing || !drawn) continue
      const { version } = drawing
      const code = await followCode(dir, drawn)
      if (!isDeepStrictEqual(code, drawing.code)) changes[id] = { version, code }
    }
    return changes
  }

  /** Take what `follow` read, but for a drawing that has been drawn again since. */
  update(changes: CodeChanges): void {
    for (const [id, { version, code }] of Object.entries(changes)) {
      const drawing = this.#drawings.get(id)
      if (drawing?.version === version) drawing.code = code
    }
  }

  /** Wait for the first page to report on a version. Undefined if none does in time. */
  drawn(version: number, timeoutMs: number): Promise<DrawingReport | undefined> {
    return new Promise(resolve => {
      const finish = (report?: DrawingReport) => {
        clearTimeout(timer)
        this.#waits.delete(version)
        resolve(report)
      }
      const timer = setTimeout(finish, timeoutMs)
      this.#waits.set(version, finish)
    })
  }

  report(version: number, report: DrawingReport): void {
    this.#waits.get(version)?.(report)
  }

  /** The drawing the agent keeps in a file, of a folder's code. */
  of(dir: string, file: string): Drawing | undefined {
    return this.list().find(drawing => drawing.dir === dir && drawing.file === file)
  }

  get(id: string): Drawing | undefined {
    return this.#drawings.get(id)
  }

  setClosed(id: string, closed: boolean): Drawing | undefined {
    const drawing = this.#drawings.get(id)
    if (drawing) drawing.closed = closed
    return drawing
  }

  list(): Drawing[] {
    return [...this.#drawings.values()]
  }

  clear(): void {
    this.#drawings.clear()
    this.#drawnCode.clear()
  }
}
