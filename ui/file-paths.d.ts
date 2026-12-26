/** A file's path before and after its change, from its part of a git diff. Only a rename makes them differ. */
export function filePaths(diff: string): { from: string, to: string }
