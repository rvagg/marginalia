// Orders a diff's files as GitHub's file tree lists them: at each level,
// directories before files, then by name.

import { filePaths } from './file-paths.js'

const collator = new Intl.Collator(undefined, { sensitivity: 'base' })

export function compareTreePaths(a, b) {
  const as = a.split('/')
  const bs = b.split('/')
  for (let i = 0; i < Math.min(as.length, bs.length); i++) {
    if (as[i] === bs[i]) continue
    const aIsDir = i < as.length - 1
    const bIsDir = i < bs.length - 1
    if (aIsDir !== bIsDir) return aIsDir ? -1 : 1
    return collator.compare(as[i], bs[i]) || (as[i] < bs[i] ? -1 : 1)
  }
  return as.length - bs.length
}

export function sortFileDiffs(diffText) {
  const start = diffText.search(/^diff --git /m)
  if (start < 0) return diffText
  const files = diffText.slice(start).split(/(?=^diff --git )/m).map((chunk) => ({ path: filePaths(chunk).to, chunk }))
  files.sort((x, y) => compareTreePaths(x.path, y.path))
  return diffText.slice(0, start) + files.map(({ chunk }) => chunk).join('')
}
