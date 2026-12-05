export type TreeNode =
  | { type: 'dir', name: string, path: string, children: TreeNode[] }
  | { type: 'file', name: string, path: string }

/** Groups paths into a tree in GitHub's order, merging single-directory chains. */
export function buildTree(paths: string[]): TreeNode[]
