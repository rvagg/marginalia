import { compareTreePaths } from './file-order.js'

// Builds the file tree GitHub shows beside a diff: directories before files,
// and a directory holding only one directory merged with it ("src/lib").
export function buildTree(paths) {
  const root = { type: 'dir', name: '', path: '', children: [] }
  for (const path of [...paths].sort(compareTreePaths)) {
    const parts = path.split('/')
    let dir = root
    for (let i = 0; i < parts.length - 1; i++) {
      const dirPath = parts.slice(0, i + 1).join('/')
      let next = dir.children.find(c => c.type === 'dir' && c.path === dirPath)
      if (!next) {
        next = { type: 'dir', name: parts[i], path: dirPath, children: [] }
        dir.children.push(next)
      }
      dir = next
    }
    dir.children.push({ type: 'file', name: parts.at(-1), path })
  }
  root.children = root.children.map(compact)
  return root.children
}

/**
 * What a key does in the tree, as on GitHub.
 * @param {Element[]} rows the rows on show
 * @param {Element} row the one with focus
 * @param {string} key
 * @returns {'press' | Element | null | undefined} 'press' to open or close a
 *   directory or go to a file, else the row to move to, null when there's none
 *   that way; undefined for a key the tree doesn't use
 */
export function treeKey(rows, row, key) {
  const at = rows.indexOf(row)
  switch (key) {
    case 'Enter':
    case ' ': return 'press'
    case 'ArrowUp': return rows[at - 1] ?? null
    case 'ArrowDown': return rows[at + 1] ?? null
    case 'Home': return rows[0]
    case 'End': return rows.at(-1)
    case 'ArrowRight':
      if (row.ariaExpanded === 'false') return 'press'
      return row.ariaExpanded === 'true' ? rows[at + 1] : null
    case 'ArrowLeft':
      if (row.ariaExpanded === 'true') return 'press'
      return rows.slice(0, at).findLast((above) => Number(above.ariaLevel) < Number(row.ariaLevel)) ?? null
  }
}

function compact(node) {
  if (node.type === 'file') return node
  while (node.children.length === 1 && node.children[0].type === 'dir') {
    const only = node.children[0]
    node = { ...only, name: `${node.name}/${only.name}` }
  }
  return { ...node, children: node.children.map(compact) }
}
