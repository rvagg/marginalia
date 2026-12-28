import { readFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'

/** As much of a file as the page opens in the diff. */
const MAX_LINES = 5000
const MAX_BYTES = 2 * 1024 * 1024

/** The project's code that a drawing shows, as it was when drawn. */
export interface DrawingCode {
  /** The lines each data-code value asks for, inclusive. */
  refs: Record<string, { file: string, from: number, to: number }>
  /** The whole text of each file, which the page needs to match it to the diff. */
  files: Record<string, string>
}

/**
 * Read the code that a drawing's data-code attributes name, each a path in the
 * project with an optional line or range: `src/a.ts`, `src/a.ts:12`,
 * `src/a.ts:12-30`, or `src/a.ts:12-` for the rest of the file. A range may run
 * past the end.
 * Rejects with the reason, for the agent, when a value can't be shown.
 */
export async function readCode(projectDir: string, html: string): Promise<DrawingCode> {
  const code: DrawingCode = { refs: {}, files: {} }
  let bytes = 0
  // Only inside a tag: a drawing may also mention data-code in its text.
  for (const [, double, single] of html.matchAll(/<[a-z][^<>]*\sdata-code\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const ref = unescape(double ?? single ?? '')
    if (code.refs[ref]) continue
    const [, path = '', first, last] = /^(.*?)(?::(\d+)(?:-(\d*))?)?$/.exec(ref) ?? []
    const fail = (why: string) => new Error(`data-code="${ref}": ${why}`)

    const file = relative(projectDir, resolve(projectDir, path)).replaceAll('\\', '/')
    if (!file || file.startsWith('../') || isAbsolute(file)) throw fail('the path must be a file in the project')
    if (code.files[file] === undefined) {
      const text = await readFile(resolve(projectDir, file), 'utf-8')
        .catch((err: NodeJS.ErrnoException) => { throw fail(`can't read it (${err.code})`) })
      if (text.includes('\0')) throw fail("it isn't a text file")
      bytes += Buffer.byteLength(text)
      if (bytes > MAX_BYTES) throw fail(`the files shown come to over ${MAX_BYTES / 1024 / 1024} MB`)
      code.files[file] = text
    }

    const total = code.files[file].replace(/\n$/, '').split('\n').length
    const from = first === undefined ? 1 : Number(first)
    const to = Math.min(total, last ? Number(last) : first === undefined || last === '' ? total : from)
    if (code.files[file] === '') throw fail('the file is empty')
    if (from > total) throw fail(`the file has ${total} lines`)
    if (from < 1 || to < from) throw fail('lines count from 1, first to last')
    if (to - from >= MAX_LINES) throw fail(`that's ${to - from + 1} lines; show up to ${MAX_LINES}`)
    code.refs[ref] = { file, from, to }
  }
  return code
}

// As the browser reads the attribute, which is what the page looks lines up by.
function unescape(value: string): string {
  return value.replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
}
