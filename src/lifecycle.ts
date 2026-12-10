import type { EventEmitter } from 'node:events'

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
