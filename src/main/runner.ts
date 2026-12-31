import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { stopTree } from './processes'
import { arduinoTools, MISSING_TOOLS } from './tools'

// Builds, uploads and board detection share the board and its port, so only one runs at a time.

let running: ChildProcess | null = null
let busy = false
let stopped = false
/** What else to do when the person presses Stop, for work that isn't a program on this computer. */
const stoppers = new Set<() => void>()

export const isBuilding = (): boolean => busy
/** True after the person pressed Stop. */
export const wasStopped = (): boolean => stopped

/** Calls back on Stop, until the function it gives is called. */
export function onStop(listener: () => void): () => void {
  stoppers.add(listener)
  return () => void stoppers.delete(listener)
}

export async function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  if (busy) throw new Error('Something is already running. Stop it first.')
  busy = true
  stopped = false
  try {
    return await work()
  } finally {
    busy = false
  }
}

/** Runs a program to its end, or stops it after a time limit. */
export async function runProgram(
  program: string, args: string[], env: NodeJS.ProcessEnv, limit?: number
): Promise<{ out: string; err: string; code: number | null }> {
  const child = spawn(program, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env })
  running = child
  let out = ''
  let err = ''
  child.stdout.setEncoding('utf8').on('data', (text: string) => (out += text))
  child.stderr.setEncoding('utf8').on('data', (text: string) => (err += text))
  const timer = limit && setTimeout(() => { if (child.pid) stopTree(child.pid) }, limit)
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    return { out, err, code }
  } finally {
    clearTimeout(timer)
    running = null
  }
}

export async function runTool(args: string[]): Promise<{ out: string; err: string }> {
  const { cli, env } = arduinoTools()
  if (!existsSync(cli)) throw new Error(MISSING_TOOLS)
  return runProgram(cli, args, env)
}

export function stopBuild(): void {
  if (!busy) return
  stopped = true
  if (running?.pid) stopTree(running.pid)
  for (const stop of [...stoppers]) stop()
}
