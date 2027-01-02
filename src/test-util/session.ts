import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { WebSocket } from 'ws'
import './clean-env.js'

export const SERVER = fileURLToPath(new URL('../server.js', import.meta.url))
// Far longer than anything takes, even on a busy CI machine.
const PATIENCE_MS = 15_000

export type Message = Record<string, any> & { type: string }

/** Messages in the order they arrived, until a test takes them. */
class Inbox extends EventEmitter {
  #messages: Message[] = []

  protected add(message: Message): void {
    this.#messages.push(message)
    this.emit('added')
  }

  /** Take the next message of this type, now or when it arrives. */
  async next(type: string): Promise<Message> {
    const signal = AbortSignal.timeout(PATIENCE_MS)
    for (;;) {
      const index = this.#messages.findIndex(message => message.type === type)
      if (index >= 0) return this.#messages.splice(index, 1)[0]!
      await once(this, 'added', { signal }).catch(() => {
        throw new Error(`no "${type}" arrived, only [${this.#messages.map(({ type }) => type)}]`)
      })
    }
  }

  /** How many messages of this type have arrived and haven't been taken. */
  count(type: string): number {
    return this.#messages.filter(message => message.type === type).length
  }
}

/** The agent's end of a session. Its messages are the notifications it was sent, by method. */
export class Agent extends Inbox {
  readonly client: Client
  /** What the client adds to every tool call. */
  meta: Record<string, unknown> | undefined

  constructor(name: string, meta?: Record<string, unknown>) {
    super()
    this.meta = meta
    this.client = new Client({ name, version: '1' })
    this.client.fallbackNotificationHandler = async ({ method, params }) => { this.add({ ...params, type: method }) }
  }

  /** Call a tool and return what it says. */
  async call(name: string, args: Record<string, unknown> = {}): Promise<string> {
    const { content } = CallToolResultSchema.parse(
      await this.client.callTool({ name, arguments: args, _meta: this.meta }, undefined, { timeout: PATIENCE_MS }))
    return content.map(part => part.type === 'text' ? part.text : assert.fail(`${name} returned ${part.type}`)).join('\n\n')
  }
}

/** A review page, as its server sees it. */
export class Page extends Inbox {
  /** What the server sent it on connecting, with what the review's first folder has in it. */
  init: Message = { type: 'init' }
  readonly closed: Promise<unknown>
  #socket: WebSocket

  constructor(address: string) {
    super()
    this.#socket = new WebSocket(address.replace(/^http/, 'ws'), ['marginalia'])
    this.#socket.on('message', raw => { this.add(JSON.parse(raw.toString())) })
    this.closed = once(this.#socket, 'close')
  }

  /** Send a message, about the first folder unless it says. */
  send(message: Message): void {
    this.#socket.send(JSON.stringify({ dir: this.init.dir, ...message }))
  }

  /** Send a comment or reply, and return the server's answer to it. */
  async submit(message: Message, client_id: string = randomUUID()): Promise<Message> {
    this.send({ ...message, client_id })
    const answer = await this.next('ack')
    assert.equal(answer.client_id, client_id)
    return answer
  }
}

interface SessionOptions {
  /** The name the agent's client gives. */
  client?: string
  /** What its client adds to every tool call. */
  meta?: Record<string, unknown>
  /** Settings for marginalia. */
  env?: Record<string, string>
}

/**
 * An agent in a project of its own, with marginalia in its config. When the
 * test ends the agent closes, and marginalia has to exit and leave nothing in
 * the temporary folder. The project has one commit, by Ada.
 */
export async function openSession(t: TestContext, { client = 'claude-code', meta, env = {} }: SessionOptions = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'marginalia-session-')))
  const [dir, temp] = [join(home, 'project'), join(home, 'temp')]
  await Promise.all([mkdir(dir), mkdir(temp)])
  await writeFile(join(home, 'gitconfig'), '[user]\n\tname = Ada\n\temail = ada@example.com\n[init]\n\tdefaultBranch = main\n')
  const childEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: join(home, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GH_CONFIG_DIR: join(home, 'gh'),
    TMPDIR: temp,
    TEMP: temp,
    TMP: temp,
    ...env
  }

  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, env: childEnv, encoding: 'utf-8' }).trim()
  const write = (file: string, text: string) => writeFile(join(dir, file), text)
  git('init', '-q')
  await write('a.ts', 'one\ntwo\nthree\n')
  git('add', '.')
  git('commit', '-q', '-m', 'add a')

  const child = spawn(process.execPath, [SERVER], { cwd: dir, env: childEnv })
  const exited = once(child, 'exit')
  let log = ''
  child.stderr.on('data', chunk => { log += chunk })
  t.after(async () => {
    child.stdin.end()
    const inTime = await Promise.race([exited, delay(PATIENCE_MS, null, { ref: false })])
    child.kill('SIGKILL')
    await exited
    const left = await readdir(temp)
    await rm(home, { recursive: true, force: true, maxRetries: 5 })
    if (!t.passed) t.diagnostic(`marginalia logged:\n${log}`)
    assert.deepEqual(inTime, [0, null], `marginalia didn't exit cleanly. It logged:\n${log}`)
    assert.deepEqual(left, [])
  })

  const agent = new Agent(client, meta)
  // Fails whatever the agent is waiting for, rather than leaving it to time out.
  void exited.then(() => agent.client.close())
  // The transport only reads one stream and writes another, so it serves this end too.
  await agent.client.connect(new StdioServerTransport(child.stdout, child.stdin))

  let address = ''
  return {
    agent, home, dir, git, write,
    /** Ask for marginalia, and return what the agent is told. */
    async start(args: Record<string, unknown> = {}): Promise<string> {
      const report = await agent.call('start', args)
      address = /^marginalia started at (\S+)/.exec(report)?.[1] ?? address
      return report
    },
    /** Where its page is. */
    url: () => address,
    /** Open the review in another tab. */
    async openPage(): Promise<Page> {
      const page = new Page(address)
      const init = await page.next('init')
      page.init = { ...init.folders[0], ...init }
      return page
    },
    /** Request something of the review's as its page does. */
    get: (path: string) => fetch(address + path)
  }
}

export type Session = Awaited<ReturnType<typeof openSession>>

/** Wait for something that nothing announces. */
export async function until(what: string, holds: () => Promise<boolean>): Promise<void> {
  for (const end = Date.now() + PATIENCE_MS; !await holds(); await delay(20)) {
    if (Date.now() > end) throw new Error(`still waiting until ${what}`)
  }
}
