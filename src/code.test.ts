import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readCode } from './code.js'

test('data-code names a file, a line, a range or the rest of a file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-code-'))
  try {
    await mkdir(join(dir, 'project/src'), { recursive: true })
    const project = join(dir, 'project')
    await writeFile(join(dir, 'secret'), 'x\n')
    await writeFile(join(project, 'src/a.ts'), 'one\ntwo\nthree\n')
    await writeFile(join(project, 'a & b.ts'), 'only')
    await writeFile(join(project, 'empty'), '')
    await writeFile(join(project, 'image'), 'a\0b')
    await writeFile(join(project, 'long'), 'x\n'.repeat(5001))

    const { refs, files } = await readCode(project, `
      <div data-code="src/a.ts"></div><div data-code='src/a.ts:2'></div><div data-code="./src/a.ts:2-99"></div>
      <div data-code="src/a.ts:3-"></div><div data-code="a &amp; b.ts"></div><div data-code="long:2-5001"></div>`)
    assert.deepEqual(refs, {
      'src/a.ts': { file: 'src/a.ts', from: 1, to: 3 },
      'src/a.ts:2': { file: 'src/a.ts', from: 2, to: 2 },
      './src/a.ts:2-99': { file: 'src/a.ts', from: 2, to: 3 },
      'src/a.ts:3-': { file: 'src/a.ts', from: 3, to: 3 },
      'a & b.ts': { file: 'a & b.ts', from: 1, to: 1 },
      'long:2-5001': { file: 'long', from: 2, to: 5001 }
    })
    assert.equal(files['src/a.ts'], 'one\ntwo\nthree\n')

    const refused: Record<string, RegExp> = {
      'gone.ts': /can't read it \(ENOENT\)/,
      'src/a.ts:4-9': /the file has 3 lines/,
      'src/a.ts:3-2': /first to last/,
      'src/a.ts:0-2': /count from 1/,
      '../secret': /a file in the project/,
      '': /a file in the project/,
      empty: /the file is empty/,
      image: /isn't a text file/,
      long: /that's 5001 lines/
    }
    for (const [ref, why] of Object.entries(refused)) {
      await assert.rejects(readCode(project, `<div data-code="${ref}"></div>`), why, ref)
    }
    for (const html of ['<p>No code</p>', '<code>&lt;div data-code="gone.ts"&gt;</code>', '<p>Write data-code="gone.ts"</p>']) {
      assert.deepEqual(await readCode(project, html), { refs: {}, files: {} }, html)
    }
    assert.deepEqual(Object.keys((await readCode(project, '<div class="card"\n  data-code="long:1" data-mark="1">')).refs), ['long:1'])
  } finally {
    await rm(dir, { recursive: true })
  }
})
