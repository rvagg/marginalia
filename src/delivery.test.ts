import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { test } from 'node:test'
import { describeDelivery, type AgentSession, type Delivery } from './delivery.js'

const CHANNELS = '--dangerously-load-development-channels'

function judge(session: Partial<AgentSession>): Promise<Delivery> {
  return describeDelivery({
    client: 'claude-code',
    subscribed: false,
    waiting: false,
    localUrl: undefined,
    env: { CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ID: 'abc-123' },
    claudeCommand: async () => 'claude',
    ...session
  })
}

const describe = async (session: Partial<AgentSession>) => (await judge(session)).text

const launchedAs = (command: string | undefined) => describe({ claudeCommand: async () => command })

test('delivery is live for a client that subscribes, or loads marginalia as a channel', async () => {
  const live = /^Comments should reach you by themselves/
  assert.match(await describe({ client: 'omp-coding-agent', subscribed: true }), live)
  for (const command of [
    `claude ${CHANNELS} server:marginalia`,
    `/home/me/.local/bin/claude -c ${CHANNELS} server:agent-wire server:marginalia -r`,
    `claude ${CHANNELS}=server:marginalia`
  ]) assert.match(await launchedAs(command), live, command)
})

test('a terminal session without channels is given the command that turns them on', async () => {
  const off = await launchedAs('claude --model opus')
  assert.match(off, /won't reach you by themselves: this session was started without channels\./)
  assert.ok(off.includes(`\`claude ${CHANNELS} server:marginalia --resume abc-123\``))

  // --channels takes only allowlisted plugins, so it doesn't load a configured server.
  assert.match(await launchedAs('claude --channels server:marginalia'), /started without channels/)

  const others = await launchedAs(`claude ${CHANNELS} server:agent-wire "look at server:marginalia"`)
  assert.match(others, /may not reach you/)
  assert.ok(others.includes(`\`claude ${CHANNELS} server:agent-wire server:marginalia --resume abc-123\``))

  assert.match(await launchedAs(undefined), /may not reach you by themselves: marginalia can't tell/)
})

test('outside a terminal the channels flag makes no difference', async () => {
  const sdk = await describe({
    env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-ts', CLAUDE_CODE_SESSION_ID: 'abc-123' },
    claudeCommand: async () => `claude ${CHANNELS} server:marginalia`
  })
  assert.match(sdk, /won't reach you/)
  assert.match(sdk, /sdk-ts/)
  assert.doesNotMatch(sdk, /--resume/)
})

test('Claude Code without channels is given a command to wait with, and the advice only as a fallback', async () => {
  const localUrl = 'http://127.0.0.1:3456'
  for (const env of [{ CLAUDE_CODE_ENTRYPOINT: 'cli' }, { CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' }]) {
    const report = await describe({ localUrl, env })
    const [command, fallback] = [report.indexOf(`\ncurl -sS ${localUrl}/api/wait\n`), report.indexOf("won't reach you by themselves")]
    assert.ok(command > 0 && fallback > command, report)
    assert.match(await describe({ localUrl, env, waiting: true }), /leave it running/)
  }
  // With channels on, a wait as well would deliver each comment twice.
  const live = await describe({ localUrl, claudeCommand: async () => `claude ${CHANNELS} server:marginalia` })
  assert.doesNotMatch(live, /curl/)
  // Codex isn't woken when a background command ends.
  assert.doesNotMatch(await describe({ localUrl, client: 'codex-mcp-client' }), /curl/)
})

test('other clients are told to poll, and omp which setting to change', async () => {
  assert.match(await describe({ client: 'omp-coding-agent' }), /omp config set mcp\.notifications true/)
  for (const client of ['codex-mcp-client', undefined]) {
    const other = await describe({ client })
    assert.match(other, /won't reach you by themselves: this client doesn't subscribe/)
    assert.match(other, /poll_comments/)
  }
})

test('the reviewer is told to ask only when marginalia is sure of it', async () => {
  const ask = async (session: Partial<AgentSession>) => (await judge(session)).ask
  assert.equal(await ask({ client: 'codex-mcp-client' }), true)
  assert.equal(await ask({}), true)
  assert.equal(await ask({ client: 'omp-coding-agent', subscribed: true }), false)
  assert.equal(await ask({ localUrl: 'http://127.0.0.1:3456' }), false)
  assert.equal(await ask({ claudeCommand: async () => undefined }), false)
})

test('Claude Code is found through a shell between it and marginalia', { skip: process.platform === 'win32' }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-delivery-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const find = join(dir, 'find.mjs')
  await writeFile(find, `import { findClaudeCommand } from ${JSON.stringify(new URL('./delivery.js', import.meta.url).href)}
console.log(await findClaudeCommand())
`)
  // Stands in for Claude Code. The trailing exit keeps the shell from replacing itself with node.
  const claude = join(dir, 'claude.mjs')
  await writeFile(claude, `import { execFileSync } from 'node:child_process'
execFileSync('sh', ['-c', '"$0" "$1"; exit $?', process.execPath, ${JSON.stringify(find)}], { stdio: 'inherit' })
`)
  const args = [claude, CHANNELS, 'server:marginalia']
  const child = spawn(process.execPath, args, { argv0: 'claude', stdio: ['ignore', 'pipe', 'inherit'] })
  assert.equal((await text(child.stdout)).trim(), ['claude', ...args].join(' '))
})
