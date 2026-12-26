// Git writes a path with unusual characters as a C string, its non-ASCII bytes in octal.
const ESCAPES = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 }

function unquote(path) {
  if (!path.startsWith('"')) return path
  const bytes = []
  for (const [text, escape] of path.slice(1, -1).matchAll(/\\([0-7]{3}|.)|[^\\]+/g)) {
    if (!escape) bytes.push(...new TextEncoder().encode(text))
    else if (escape.length === 3) bytes.push(parseInt(escape, 8))
    else bytes.push(ESCAPES[escape] ?? escape.charCodeAt(0))
  }
  return new TextDecoder().decode(Uint8Array.from(bytes))
}

/**
 * A file's path before and after its change. Only a rename makes them differ:
 * an added or deleted file has the one path.
 * @param {string} diff one file's diff, with git's a/ and b/ prefixes
 */
export function filePaths(diff) {
  const from = diff.match(/^rename from (.+)$/m)?.[1]
  const to = diff.match(/^rename to (.+)$/m)?.[1]
  if (from && to) return { from: unquote(from), to: unquote(to) }
  // `diff --git a/path b/path`: a path can hold a space, but its two copies are the same length.
  const names = diff.slice('diff --git '.length, diff.indexOf('\n'))
  const path = unquote(names.slice((names.length + 1) / 2)).slice('b/'.length)
  return { from: path, to: path }
}
