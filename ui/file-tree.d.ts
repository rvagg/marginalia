export type TreeNode =
  | { type: 'dir', name: string, path: string, children: TreeNode[] }
  | { type: 'file', name: string, path: string }

/** Groups paths into a tree in GitHub's order, merging single-directory chains. */
export function buildTree(paths: string[]): TreeNode[]

/** The parts of a row's element that keys depend on. */
export type TreeRow = Pick<Element, 'ariaLevel' | 'ariaExpanded'>

/** What a key does with `row` focused: press it, move to another row, or null for nothing that way. Undefined for a key the tree doesn't use. */
export function treeKey<Row extends TreeRow>(rows: Row[], row: Row, key: string): 'press' | Row | null | undefined
