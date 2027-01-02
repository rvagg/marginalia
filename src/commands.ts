import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const TIMEOUT_MS = 10_000
const MAX_OUTPUT_BYTES = 1024 * 1024
const MAX_ERROR_BYTES = 64 * 1024

export interface RunOptions {
  cwd?: string
  /** Variables to set besides marginalia's own. */
  env?: NodeJS.ProcessEnv
  /** The most the command may print, 1 MB by default. */
  maxBuffer?: number
  /** How many milliseconds it may take, 10 seconds by default. */
  timeout?: number
}

/** The command was killed for taking too long, so its failure says nothing about what it was asked. */
export class CommandTimeout extends Error {}

const running = new Set<ChildProcess>()
const tempDirs = new Set<string>()

/**
 * Run a command that needs no input, and return what it printed. Rejects with a
 * CommandTimeout if it takes too long, and otherwise as execFile does: `code` is
 * the exit code, or ERR_CHILD_PROCESS_STDIO_MAXBUFFER if it printed too much.
 */
export function run(command: string, args: string[], opts: RunOptions = {}): Promise<{ stdout: string }> {
  const { cwd, env, maxBuffer = MAX_OUTPUT_BYTES, timeout = TIMEOUT_MS } = opts
  const line = [command, ...args].join(' ')
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      // A process group of its own, so that `kill` ends whatever the command started, such as a git
      // filter, but not marginalia. execFile would collect the output for us, but ignores this option.
      detached: process.platform !== 'win32'
    })
    running.add(child)
    const output: Buffer[] = []
    const errors: Buffer[] = []
    let outputBytes = 0
    let errorBytes = 0

    // Doesn't wait for the process to go, as one stuck on a dead disk can't be killed.
    const abandon = (err: Error) => {
      clearTimeout(timer)
      kill(child)
      child.stdout.destroy()
      child.stderr.destroy()
      reject(err)
    }
    const timer = setTimeout(() => {
      abandon(new CommandTimeout(`Stopped after ${timeout / 1000}s: ${line}`))
    }, timeout)

    child.stdout.on('data', (chunk: Buffer) => {
      outputBytes += chunk.length
      if (outputBytes <= maxBuffer) output.push(chunk)
      else abandon(Object.assign(new Error(`Stopped after printing ${maxBuffer} bytes: ${line}`), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }))
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (errorBytes < MAX_ERROR_BYTES) errors.push(chunk)
      errorBytes += chunk.length
    })
    child.once('error', err => {
      clearTimeout(timer)
      running.delete(child)
      reject(err)
    })
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      running.delete(child)
      const stdout = Buffer.concat(output).toString()
      if (code === 0) return resolve({ stdout })
      const stderr = Buffer.concat(errors).toString()
      reject(Object.assign(new Error(`Command failed: ${line}\n${stderr}`), { code, signal, stdout, stderr }))
    })
  })
}

/**
 * Lend `use` a temporary folder, and remove it afterwards. If a signal ends the
 * process first, `finally` doesn't run, so `cleanUp` removes it.
 */
export async function withTempDir<T>(use: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'marginalia-'))
  tempDirs.add(dir)
  try {
    return await use(dir)
  } finally {
    // A killed command can still be writing here as it goes.
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
    tempDirs.delete(dir)
  }
}

/**
 * Make a queue that runs a few tasks at a time, for when there may be a command
 * for each of many files. Once a task fails, those still waiting fail with it,
 * so a stuck disk isn't waited for again and again.
 */
export function newQueue(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  const waiting: (() => void)[] = []
  let running = 0
  let failure: { err: unknown } | undefined
  return async task => {
    if (running < limit) running++
    // The task that ends hands over its place.
    else await new Promise<void>(resolve => { waiting.push(resolve) })
    try {
      if (failure) throw failure.err
      return await task()
    } catch (err) {
      failure ??= { err }
      throw err
    } finally {
      const next = waiting.shift()
      if (next) next()
      else running--
    }
  }
}

/** Kill every running command and remove the temporary folders, for a process about to exit. */
export function cleanUp(): void {
  for (const child of running) kill(child)
  for (const dir of tempDirs) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) } catch {}
  }
}

function kill(child: ChildProcess): void {
  if (child.pid === undefined) return
  try {
    // A negative pid names the process group that `detached` gave the command. Windows has no such thing.
    if (process.platform === 'win32') child.kill()
    else process.kill(-child.pid, 'SIGKILL')
  } catch {
    // It has already gone.
  }
}
