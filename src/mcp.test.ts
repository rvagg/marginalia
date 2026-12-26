import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { CallToolResultSchema, ResourceUpdatedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { CommentMailbox, COMMENTS_RESOURCE_URI } from './comments.js'
import { createMcpServer } from './mcp.js'
import { ThreadLog } from './threads.js'

const ChannelNotificationSchema = z.object({
  method: z.literal('notifications/claude/channel'),
  params: z.object({
    content: z.string(),
    meta: z.record(z.string(), z.string())
  })
})

test('comments resource notifies subscribers and replies acknowledge delivery', async () => {
  const mailbox = new CommentMailbox()
  const broadcasts: Array<Record<string, unknown>> = []
  const { server, publishComment } = createMcpServer({
    broadcast: message => { broadcasts.push(message) },
    getUrl: () => 'http://127.0.0.1:3456',
    getLocalUrl: () => undefined,
    getProjectDir: () => '.',
    mailbox,
    threads: new ThreadLog(),
    version: 'test',
    startServer: async () => 'http://127.0.0.1:3456',
    stopServer: async () => {},
    setTitle: () => {},
    noteActivity: () => {},
    notRunning: () => 'marginalia is not running',
    isRunning: () => true
  })
  const client = new Client({ name: 'marginalia-test', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()

  let resolveUpdate!: (uri: string) => void
  const update = new Promise<string>(resolve => { resolveUpdate = resolve })
  client.setNotificationHandler(ResourceUpdatedNotificationSchema, ({ params }) => {
    resolveUpdate(params.uri)
  })
  let channelNotifications = 0
  client.setNotificationHandler(ChannelNotificationSchema, () => {
    channelNotifications++
  })

  await server.connect(serverTransport)
  await client.connect(clientTransport)

  try {
    const listed = await client.listResources()
    assert.deepEqual(listed.resources.map(resource => resource.uri), [COMMENTS_RESOURCE_URI])

    await client.subscribeResource({ uri: COMMENTS_RESOURCE_URI })
    publishComment('Please review this.', { type: 'general', thread_id: 't_1' })
    assert.equal(await update, COMMENTS_RESOURCE_URI)
    assert.equal(channelNotifications, 0)

    const firstRead = await client.readResource({ uri: COMMENTS_RESOURCE_URI })
    const firstContent = firstRead.contents[0]
    assert.ok(firstContent && 'text' in firstContent)
    assert.match(firstContent.text, /Please review this\./)
    assert.match(firstContent.text, /message_id="1"/)

    await client.callTool({
      name: 'reply',
      arguments: { thread_id: 't_1', message_id: '1', text: 'Looking into this.', ephemeral: true }
    })
    assert.equal(mailbox.read(), '')

    await client.callTool({
      name: 'reply',
      arguments: { thread_id: 't_1', message_id: '1', text: 'Done.' }
    })
    assert.equal(mailbox.read(), '')
    assert.deepEqual(broadcasts, [
      { type: 'reply', thread_id: 't_1', text: 'Looking into this.', ephemeral: true },
      { type: 'reply', thread_id: 't_1', text: 'Done.', ephemeral: false }
    ])
  } finally {
    await client.close()
    await server.close()
  }
})

test('poll_comments remains a draining fallback', async () => {
  let activity = 0
  const mailbox = new CommentMailbox()
  const { server, publishComment } = createMcpServer({
    broadcast: () => {},
    getUrl: () => '',
    getLocalUrl: () => undefined,
    getProjectDir: () => '.',
    mailbox,
    threads: new ThreadLog(),
    version: 'test',
    startServer: async () => '',
    stopServer: async () => {},
    setTitle: () => {},
    noteActivity: () => { activity++ },
    notRunning: () => 'restarted at 14:02',
    isRunning: () => false
  })
  const client = new Client({ name: 'marginalia-test', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  let resolveChannel!: (params: z.infer<typeof ChannelNotificationSchema>['params']) => void
  const channel = new Promise<z.infer<typeof ChannelNotificationSchema>['params']>(
    resolve => { resolveChannel = resolve }
  )
  client.setNotificationHandler(ChannelNotificationSchema, ({ params }) => {
    resolveChannel(params)
  })
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  publishComment('Fallback comment', { type: 'general', thread_id: 't_1' })
  assert.deepEqual(await channel, {
    content: 'Fallback comment',
    meta: { type: 'general', thread_id: 't_1', message_id: '1' }
  })

  try {
    const first = CallToolResultSchema.parse(await client.callTool({ name: 'poll_comments', arguments: {} }))
    const second = CallToolResultSchema.parse(await client.callTool({ name: 'poll_comments', arguments: {} }))
    assert.equal(first.content[0]?.type, 'text')
    assert.equal(second.content[0]?.type, 'text')
    assert.match(first.content[0]?.type === 'text' ? first.content[0].text : '', /Fallback comment/)
    assert.equal(second.content[0]?.type === 'text' ? second.content[0].text : '', 'restarted at 14:02')
    // A client polling on a loop would otherwise keep an idle review alive.
    assert.equal(activity, 0)

    // Without a review, tools relay why rather than a bare refusal.
    const args: Record<string, Record<string, unknown>> = {
      get_url: {},
      stop: {},
      reply: { thread_id: 't_1', message_id: 1, text: 'hi' },
      show_context: { file: 'a.js', startLine: 1, endLine: 2 }
    }
    for (const [name, arguments_] of Object.entries(args)) {
      const idle = CallToolResultSchema.parse(await client.callTool({ name, arguments: arguments_ }))
      assert.deepEqual(idle.content, [{ type: 'text', text: 'restarted at 14:02' }], name)
    }
    assert.equal(activity, Object.keys(args).length)
  } finally {
    await client.close()
    await server.close()
  }
})

test('once a command has waited, comments go to it and not to a channel as well', async () => {
  const mailbox = new CommentMailbox()
  const { server, publishComment } = createMcpServer({
    broadcast: () => {},
    getUrl: () => 'http://127.0.0.1:3456',
    getLocalUrl: () => 'http://127.0.0.1:3456',
    getProjectDir: () => '.',
    mailbox,
    threads: new ThreadLog(),
    version: 'test',
    startServer: async () => '',
    stopServer: async () => {},
    setTitle: () => {},
    noteActivity: () => {},
    notRunning: () => '',
    isRunning: () => true
  })
  const client = new Client({ name: 'claude-code', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const channelled: string[] = []
  client.setNotificationHandler(ChannelNotificationSchema, ({ params }) => { channelled.push(params.content) })
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  try {
    const handed: string[] = []
    mailbox.wait(text => { handed.push(text) })
    const report = CallToolResultSchema.parse(await client.callTool({ name: 'get_url', arguments: {} }))
    assert.match(report.content[0]?.type === 'text' ? report.content[0].text : '', /leave it running/)

    publishComment('First', { type: 'general', thread_id: 't_1' })
    // Arrives while the agent handles the first, before it waits again.
    publishComment('Second', { type: 'general', thread_id: 't_2' })
    await client.listTools()
    assert.deepEqual(channelled, [])
    assert.equal(handed.length, 1)
    assert.match(handed[0]!, /First/)
  } finally {
    await client.close()
    await server.close()
  }
})

test('a final reply joins the thread record and an ephemeral one does not', async () => {
  const threads = new ThreadLog()
  threads.open({ id: 't_1', file: 'a.js' }, 'Why?', 1)
  threads.setResolved('t_1', true)
  const broadcasts: Array<Record<string, unknown>> = []
  const { server } = createMcpServer({
    broadcast: message => { broadcasts.push(message) },
    getUrl: () => 'http://127.0.0.1:3456',
    getLocalUrl: () => undefined,
    getProjectDir: () => '.',
    mailbox: new CommentMailbox(),
    threads,
    version: 'test',
    startServer: async () => 'http://127.0.0.1:3456',
    stopServer: async () => {},
    setTitle: () => {},
    noteActivity: () => {},
    notRunning: () => 'marginalia is not running',
    isRunning: () => true
  })
  const client = new Client({ name: 'Claude Code', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)

  try {
    await client.callTool({ name: 'reply', arguments: { thread_id: 't_1', message_id: '1', text: 'Checking.', ephemeral: true } })
    assert.equal(threads.list()[0]?.messages.length, 1)

    await client.callTool({ name: 'reply', arguments: { thread_id: 't_1', message_id: '1', text: 'Because.' } })
    const [thread] = threads.list()
    assert.equal(thread?.resolved, false)
    const { at, ...reply } = thread?.messages.at(-1) ?? { at: 0 }
    assert.equal(typeof at, 'number')
    assert.deepEqual(reply, { from: 'assistant', text: 'Because.', name: 'claude' })
    assert.deepEqual(broadcasts, [
      { type: 'reply', thread_id: 't_1', text: 'Checking.', ephemeral: true },
      { type: 'thread', thread }
    ])
  } finally {
    await client.close()
    await server.close()
  }
})

test('start passes a title, and set_title renames without a running review', async () => {
  const starts: unknown[] = []
  const titles: string[] = []
  const { server } = createMcpServer({
    broadcast: () => {},
    getUrl: () => '',
    getLocalUrl: () => undefined,
    getProjectDir: () => '.',
    mailbox: new CommentMailbox(),
    threads: new ThreadLog(),
    version: 'test',
    startServer: async (opts) => { starts.push(opts); return 'http://127.0.0.1:3456' },
    stopServer: async () => {},
    setTitle: title => { titles.push(title) },
    noteActivity: () => {},
    notRunning: () => 'not running',
    isRunning: () => false
  })
  const client = new Client({ name: 'marginalia-test', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  try {
    await client.callTool({ name: 'start', arguments: { title: ' Session titles ' } })
    assert.deepEqual(starts, [{ title: 'Session titles' }])
    const renamed = CallToolResultSchema.parse(await client.callTool({ name: 'set_title', arguments: { title: 'Idle stop' } }))
    await client.callTool({ name: 'set_title', arguments: { title: '' } })
    assert.deepEqual(titles, ['Idle stop', ''])
    assert.deepEqual(renamed.content, [{ type: 'text', text: 'title set to "Idle stop"' }])
    const long = CallToolResultSchema.parse(await client.callTool({ name: 'set_title', arguments: { title: 'x'.repeat(121) } }))
    assert.match(long.content[0]?.type === 'text' ? long.content[0].text : '', /^error:/)
  } finally {
    await client.close()
    await server.close()
  }
})
