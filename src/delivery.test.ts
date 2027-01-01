import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describeDelivery, type AgentSession, type Delivery } from './delivery.js'
import type { ClaudeSession } from './session.js'

const CHANNELS = '--dangerously-load-development-channels'

function judge(session: Partial<AgentSession>, claude: Partial<ClaudeSession> = {}): Promise<Delivery> {
  return describeDelivery({
    client: 'claude-code',
    subscribed: false,
    waiting: false,
    localUrl: undefined,
    codexWakes: async () => false,
    dir: '.',
    base: undefined,
    claude: { sessionId: 'abc-123', entrypoint: 'cli', command: async () => 'claude', ...claude },
    ...session
  })
}

const describe = async (session: Partial<AgentSession>, claude?: Partial<ClaudeSession>) => (await judge(session, claude)).text

const launchedAs = (command: string | undefined) => describe({}, { command: async () => command })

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
  const sdk = await describe({}, {
    entrypoint: 'sdk-ts',
    command: async () => `claude ${CHANNELS} server:marginalia`
  })
  assert.match(sdk, /won't reach you/)
  assert.match(sdk, /sdk-ts/)
  assert.doesNotMatch(sdk, /--resume/)
})

test('Claude Code without channels is given a command to wait with, and the advice only as a fallback', async () => {
  const localUrl = 'http://127.0.0.1:3456'
  for (const entrypoint of ['cli', 'sdk-ts']) {
    const report = await describe({ localUrl }, { entrypoint })
    const [command, fallback] = [report.indexOf(`\ncurl -sS ${localUrl}/api/wait\n`), report.indexOf("won't reach you by themselves")]
    assert.ok(command > 0 && fallback > command, report)
    assert.match(await describe({ localUrl, waiting: true }, { entrypoint }), /leave it running/)
  }
  // With channels on, a wait as well would deliver each comment twice.
  const live = await describe({ localUrl }, { command: async () => `claude ${CHANNELS} server:marginalia` })
  assert.doesNotMatch(live, /curl/)
  // Codex isn't woken when a background command ends.
  assert.doesNotMatch(await describe({ localUrl, client: 'codex-mcp-client' }), /curl/)
})

test('other clients are told to poll, and omp which setting to change', async () => {
  assert.match(await describe({ client: 'omp-coding-agent' }), /omp config set mcp\.notifications true/)
  const other = await describe({ client: undefined })
  assert.match(other, /won't reach you by themselves: this client doesn't subscribe/)
  assert.match(other, /poll_comments/)
})

test('Codex is told to poll only if marginalia has no way to wake it', async () => {
  const client = 'codex-mcp-client'
  assert.match(await describe({ client, codexWakes: async () => true }), /^Comments should reach you by themselves/)
  const off = await describe({ client })
  assert.match(off, /won't reach you by themselves: marginalia couldn't wake this session/)
  assert.match(off, /poll_comments.*version 0\.149\.0 or later/)
})

test('the reviewer is told to ask only when marginalia is sure of it', async () => {
  const ask = async (session: Partial<AgentSession>, claude?: Partial<ClaudeSession>) => (await judge(session, claude)).ask
  assert.equal(await ask({ client: 'codex-mcp-client' }), true)
  assert.equal(await ask({ client: 'codex-mcp-client', codexWakes: async () => true }), false)
  assert.equal(await ask({}), true)
  assert.equal(await ask({ client: 'omp-coding-agent', subscribed: true }), false)
  assert.equal(await ask({ localUrl: 'http://127.0.0.1:3456' }), false)
  assert.equal(await ask({}, { command: async () => undefined }), false)
})
