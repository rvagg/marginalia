// The lines that the reviewer opened in each file, and the files they come
// from. They go into the diff's text before it is drawn.

import { splitFiles } from './draw-diff.js'
import { commentRanges, expandDiff, fileLines, fitsDiff, moveRanges, newBlobId, wholeFileRanges } from './expand.js'

const fileKey = (chunk) => chunk.slice(0, chunk.indexOf('\n'))

/**
 * @param {(path: string) => Promise<Response>} fetchApi
 */
export function createHiddenLines(fetchApi) {
  // A file's `diff --git` line -> { file, id, lines, ranges, all }: its name on
  // the page, the blob ID and lines of its new version, the ranges opened step
  // by step, and whether the whole file was opened. A file has one once it is
  // opened, or searched for a comment's line.
  const expansions = new Map()
  // Blobs that can't be opened: too large, not the text the diff shows, or
  // asked for while disconnected, which a new connection clears.
  const unexpandable = new Set()

  function storeVersion(chunk, file, lines) {
    const id = newBlobId(chunk)
    const expansion = expansions.get(fileKey(chunk))
    if (!expansion) expansions.set(fileKey(chunk), { file, id, lines, ranges: [], all: false })
    else Object.assign(expansion, { id, lines, ranges: moveRanges(expansion.ranges, expansion.lines, lines) })
  }

  async function fetchNewVersion(chunk) {
    const id = newBlobId(chunk)
    if (!id) return null
    try {
      const res = await fetchApi('/api/blob/' + id)
      const lines = res.ok ? fileLines((await res.json()).text) : null
      if (lines && fitsDiff(chunk, lines)) return lines
    } catch {}
    unexpandable.add(id)
    return null
  }

  // Null too while a file's expansion still describes its previous version.
  function expansionOf(chunk) {
    const expansion = expansions.get(fileKey(chunk))
    return expansion && expansion.id === newBlobId(chunk) ? expansion : null
  }

  return {
    expansionOf,
    canExpand: (chunk) => !unexpandable.has(newBlobId(chunk)),
    /** Lets the files that couldn't be fetched be asked for again. */
    retry: () => unexpandable.clear(),

    /** The parts of a new diff whose opened files have changed. Forgets the files that left it. */
    editedIn(diffText) {
      if (!expansions.size) return []
      const files = new Map(splitFiles(diffText).map((chunk) => [fileKey(chunk), chunk]))
      for (const key of expansions.keys()) if (!files.has(key)) expansions.delete(key)
      return [...expansions.keys()].map((key) => files.get(key)).filter((chunk) => !expansionOf(chunk))
    },

    /**
     * Gets the new versions of edited files, so that their opened lines stay open.
     * @returns {Promise<boolean>} false if their diff was no longer current by then
     */
    async follow(edited, isCurrent) {
      const files = edited.map((chunk) => expansions.get(fileKey(chunk)).file)
      const versions = await Promise.all(edited.map(fetchNewVersion))
      if (!isCurrent()) return false
      for (const [i, chunk] of edited.entries()) {
        if (versions[i]) storeVersion(chunk, files[i], versions[i])
      }
      return true
    },

    /**
     * Gets the lines of a file's new version, unless it can't be opened.
     * @returns {Promise<boolean>} false if its diff was no longer current by then
     */
    async load(chunk, file, isCurrent) {
      if (expansionOf(chunk)) return true
      const lines = await fetchNewVersion(chunk)
      if (!isCurrent()) return false
      // Another caller may have got here first.
      if (lines && !expansionOf(chunk)) storeVersion(chunk, file, lines)
      return true
    },

    /** A file's part of the diff with its opened lines, and those of its comments. */
    expandChunk(chunk, commentTargets) {
      const expansion = expansionOf(chunk)
      if (!expansion) return chunk
      const { file, lines, ranges, all } = expansion
      return expandDiff(chunk, lines, [
        ...ranges,
        ...(all ? wholeFileRanges(chunk, lines.length) : []),
        ...commentRanges(chunk, lines, commentTargets(file))
      ])
    }
  }
}
