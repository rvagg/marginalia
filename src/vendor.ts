import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Browser libraries served from the installed packages, at the versions
// package.json pins, so the page loads nothing from another host.
const FILES: Record<string, readonly [pkg: string, path: string]> = {
  'diff2html.min.css': ['diff2html', 'bundles/css/diff2html.min.css'],
  'diff2html-ui.min.js': ['diff2html', 'bundles/js/diff2html-ui.min.js'],
  'marked.umd.js': ['marked', 'lib/marked.umd.js'],
  'hljs-github.min.css': ['highlight.js', 'styles/github.min.css'],
  'hljs-github-dark.min.css': ['highlight.js', 'styles/github-dark.min.css']
}

/**
 * The file on disk for a name under `/vendor/`.
 * @returns undefined for any name outside the fixed list
 */
export function vendorFile(name: string): string | undefined {
  if (!Object.hasOwn(FILES, name)) return undefined
  const [pkg, path] = FILES[name]!
  return join(dirname(fileURLToPath(import.meta.resolve(`${pkg}/package.json`))), path)
}
