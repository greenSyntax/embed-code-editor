import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { ToolProgress } from '../shared/api'
import { sourceArgs } from './boards'
import { arduinoTools, MISSING_TOOLS } from './tools'

let active: ChildProcess | null = null
const children = new Set<ChildProcess>()
let busy = false
let cancelled = false

/** True while a board package or library is being changed. */
export const toolsBusy = (): boolean => busy

let setup: Promise<void> | null = null

/** False on the first start, when the folder for board packages is still empty. */
export function isSetUp(): boolean {
  const data = arduinoTools().env.ARDUINO_DIRECTORIES_DATA!
  return !setup && ['package_index.json', join('packages', 'builtin')].every((name) => existsSync(join(data, name)))
}

/**
 * Fills the folder for board packages on the first start. arduino-cli does this in whichever command comes first,
 * but several at once get in each other's way, so all others wait for this one.
 */
export function setUpTools(): Promise<void> {
  if (isSetUp()) return Promise.resolve()
  setup ??= start(['core', 'search', ...sourceArgs()], undefined, { ARDUINO_NETWORK_CONNECTION_TIMEOUT: '10m' })
    .then(() => { setup = null; if (!isSetUp()) throw new Error() })
    .catch((error: Error) => {
      setup = null
      throw error.message === MISSING_TOOLS ? error : new Error("The board list couldn't be downloaded. Check your internet connection.")
    })
  return setup
}

export async function runCli(args: string[], onText?: (text: string) => void, extra: NodeJS.ProcessEnv = {}): Promise<string> {
  await setUpTools()
  return start(args, onText, extra)
}

/** What went wrong, from the last line, or from a report if the command was asked for JSON. */
function reason(err: string): string {
  try {
    const { error } = JSON.parse(err) as { error?: unknown }
    if (typeof error === 'string' && error) return error
  } catch {
    // It was text.
  }
  return err.trim().split('\n').pop() || 'The build tool failed.'
}

function start(args: string[], onText?: (text: string) => void, extra: NodeJS.ProcessEnv = {}): Promise<string> {
  const { cli, env } = arduinoTools()
  if (!existsSync(cli)) return Promise.reject(new Error(MISSING_TOOLS))
  return new Promise((resolve, reject) => {
    const child = spawn(cli, args, { env: { ...env, ...extra }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    children.add(child)
    // Only long-running work reports text, and only that can be cancelled.
    if (onText) active = child
    let out = ''
    let err = ''
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      out += text
      onText?.(text)
    })
    child.stderr.setEncoding('utf8').on('data', (text: string) => (err += text))
    child.once('error', reject)
    child.once('close', (code) => {
      children.delete(child)
      if (active === child) active = null
      if (code === 0) return resolve(out)
      reject(new Error(cancelled ? 'Cancelled.' : reason(err)))
    })
  })
}

export const runJson = async <T>(args: string[]): Promise<T> => JSON.parse(await runCli([...args, '--json'])) as T

/** Runs one change at a time. */
export async function exclusive<T>(work: () => Promise<T>): Promise<T> {
  if (busy) throw new Error('Another board or library change is still running.')
  busy = true
  cancelled = false
  try {
    return await work()
  } finally {
    busy = false
  }
}

/** Runs an install and reports readable progress. */
export async function runWithProgress(
  args: string[],
  report: (progress: ToolProgress) => void,
  extra?: NodeJS.ProcessEnv
): Promise<void> {
  let last = ''
  await runCli(
    args,
    (text) => {
      // Progress bars rewrite one line, so only the newest piece matters.
      const line = text.split(/[\r\n]+/).map((part) => part.trim()).filter(Boolean).pop()
      if (!line) return
      const percent = /([\d.]+)%/.exec(line)?.[1]
      const label = (percent ? line.replace(/\s+[\d.]+ \w*B \/.*$/, '') : line).replace(/\.+$/, '')
      const progress = {
        text: percent && !label.startsWith('Downloading') ? `Downloading ${label}` : label,
        percent: percent ? Math.floor(Number(percent)) : null
      }
      const key = JSON.stringify(progress)
      if (key !== last) report(progress)
      last = key
    },
    // The default of one minute covers a whole file, and compilers can be hundreds of megabytes.
    { ARDUINO_NETWORK_CONNECTION_TIMEOUT: '30m', ...extra }
  )
}

/** Ends everything still running when the app closes. */
export function stopToolTasks(): void {
  for (const child of children) child.kill()
}

export function cancelToolChange(): void {
  if (!active) return
  cancelled = true
  active.kill()
}
