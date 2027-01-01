import type { EventEmitter } from 'node:events'
import type { Server, Socket } from 'node:net'

type ParentInput = EventEmitter & Pick<NodeJS.ReadStream, 'readableEnded' | 'destroyed'>
type ParentOutput = EventEmitter

export function watchParentDisconnect(
  input: ParentInput,
  output: ParentOutput,
  errorOutput: ParentOutput,
  onDisconnect: (reason: string) => void
): void {
  let disconnected = false
  const disconnect = (reason: string) => () => {
    if (disconnected) return
    disconnected = true
    onDisconnect(reason)
  }

  input.once('end', disconnect('parent closed stdin'))
  input.once('close', disconnect('stdin closed'))
  input.once('error', disconnect('stdin failed'))
  output.once('error', disconnect('stdout failed'))
  errorOutput.once('error', disconnect('stderr failed'))

  if (input.readableEnded || input.destroyed) disconnect('stdin already closed')()
}

/**
 * Returns a function that closes `server`, giving its connections `graceMs` to
 * finish before cutting them off. Call it before the server listens.
 */
export function closeWithin(server: Server, graceMs: number): () => Promise<void> {
  const open = new Set<Socket>()
  server.on('connection', (socket: Socket) => {
    open.add(socket)
    socket.once('close', () => { open.delete(socket) })
  })
  return async () => {
    const cutOff = setTimeout(() => { for (const socket of open) socket.destroy() }, graceMs)
    await new Promise<void>(resolve => { server.close(() => { resolve() }) })
    clearTimeout(cutOff)
  }
}

/**
 * Returns a function that runs tasks one at a time, in the order it's given
 * them. One that fails doesn't hold up the next, and one whose signal is aborted
 * before its turn doesn't run.
 */
export function takeTurns(): <T>(task: () => Promise<T>, signal?: AbortSignal) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve()
  return (task, signal) => {
    const result = last.then(() => {
      signal?.throwIfAborted()
      return task()
    })
    last = result.catch(() => {})
    return result
  }
}
