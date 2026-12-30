import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const SRC = fileURLToPath(new URL('../src', import.meta.url))

/** Where marginalia's own code matches `pattern`, but for the files that may. */
async function findOutside(allowed: string[], pattern: RegExp): Promise<string> {
  const files = (await readdir(SRC, { recursive: true }))
    .filter(file => file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.startsWith('test-util') && !allowed.includes(file))
  assert.ok(files.length > 10, 'the source is where this test looks')
  const found = await Promise.all(files.map(async file => {
    const lines = (await readFile(join(SRC, file), 'utf-8')).split(/\r?\n/)
    return lines.flatMap((line, i) => pattern.test(line) ? `${file}:${i + 1}: ${line.trim()}` : [])
  }))
  return found.flat().join('\n')
}

test("code that serves a session doesn't look for its folder or settings in the process", async () => {
  // Writing to the log is all that means the same in every process.
  const found = await findOutside(['commands.ts', 'server.ts', 'session.ts'], /\bprocess\.(?!stderr\b)\w|= process$|node:process/)
  assert.ok(!found, `take these from the session's description, in src/session.ts:\n${found}`)
})

test('every command is run with a time limit', async () => {
  const found = await findOutside(['commands.ts'], /child_process/)
  assert.ok(!found, `use run, in src/commands.ts:\n${found}`)
})
