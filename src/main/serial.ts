import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { BAUD_RATES, type SerialState } from '../shared/api'
import { deviceState } from './devices'
import { stopTree } from './processes'
import { arduinoTools, MISSING_TOOLS } from './tools'

// Shows what the board sends, through "arduino-cli monitor". One port at a time.

/** arduino-cli doesn't say when the port is open. If it hasn't failed by now, it is. */
const OPEN_TIME = 1500
const RETRY_DELAY = 1000
const MAX_TRIES = 4
/** Text is passed on in batches, so a fast board can't flood the page. */
const BATCH_TIME = 50

/** What the person asked for. Kept while the board is unplugged or being uploaded to. */
let wanted: { port: string; baud: number } | null = null
/** A port that an upload is using. */
let reserved: string | null = null
let running: ChildProcess | null = null
let tries = 0
let retry: NodeJS.Timeout | undefined
let state: SerialState = { status: 'off', port: null, baud: null, error: null }
let publishState: (state: SerialState) => void = () => {}
let publishText: (text: string) => void = () => {}
let pending = ''
let batch: NodeJS.Timeout | undefined

export const serialState = (): SerialState => state

export function onSerial(onState: (state: SerialState) => void, onText: (text: string) => void): void {
  publishState = onState
  publishText = onText
}

function setStatus(status: SerialState['status'], error: string | null = null): void {
  state = { status, port: wanted?.port ?? null, baud: wanted?.baud ?? null, error }
  publishState(state)
}

function flush(): void {
  clearTimeout(batch)
  batch = undefined
  if (pending) publishText(pending)
  pending = ''
}

const isConnected = (port: string): boolean =>
  deviceState().devices.some((device) => device.connected && device.address === port)

/** Reasons that trying again won't fix. */
function lastingProblem(text: string): string | null {
  if (/busy/i.test(text)) return 'Another app is using this port. Close it, then connect again.'
  if (/permission denied/i.test(text)) {
    return process.platform === 'linux'
      ? 'You don\'t have permission to use this port. Add yourself to the "dialout" group, then sign in again.'
      : 'This port can\'t be opened. Another app may be using it.'
  }
  return null
}

function giveUp(error: string): void {
  wanted = null
  setStatus('off', error)
}

function start(): void {
  clearTimeout(retry)
  if (!wanted || running) return
  if (wanted.port === reserved) return setStatus('waiting')
  const { cli, env } = arduinoTools()
  if (!existsSync(cli)) return giveUp(MISSING_TOOLS)
  // The short timeout skips a search for ports that are already known here.
  const child = spawn(
    cli,
    ['monitor', '--quiet', '--discovery-timeout', '50ms', '--port', wanted.port, '--config', `baudrate=${wanted.baud}`],
    // Input stays open, because arduino-cli quits when it closes.
    { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
  )
  running = child
  setStatus('connecting')
  const opened = (): void => {
    clearTimeout(timer)
    if (running !== child || state.status === 'connected') return
    tries = 0
    setStatus('connected')
  }
  const timer = setTimeout(opened, OPEN_TIME)
  let problem = ''
  child.stdin.on('error', () => {})
  child.stdout.setEncoding('utf8').on('data', (text: string) => {
    if (running !== child) return
    opened()
    pending += text
    batch ??= setTimeout(flush, BATCH_TIME)
  })
  child.stderr.setEncoding('utf8').on('data', (text: string) => (problem += text))
  let ended = false
  const end = (): void => {
    clearTimeout(timer)
    if (ended) return
    ended = true
    if (running !== child) return
    running = null
    flush()
    if (!wanted) return
    const lasting = lastingProblem(problem)
    if (lasting) return giveUp(lasting)
    // The board was unplugged, or is restarting.
    if (isConnected(wanted.port) && ++tries >= MAX_TRIES) {
      return giveUp(problem.trim().split('\n').pop() || 'The connection to the board was lost.')
    }
    setStatus('waiting')
    retry = setTimeout(serialDevicesChanged, RETRY_DELAY)
  }
  child.once('error', end)
  child.once('close', end)
}

/** Ends the monitor and waits until the port is free. */
async function stop(): Promise<void> {
  clearTimeout(retry)
  const child = running
  running = null
  flush()
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()))
  stopTree(child.pid)
  await closed
}

/** Connects again when a board comes back. */
export function serialDevicesChanged(): void {
  if (wanted && !running && isConnected(wanted.port)) start()
}

export async function openSerial(port: string, baud: number): Promise<void> {
  // Only ports found on this computer reach the command line.
  if (!isConnected(port)) throw new Error('That device is no longer connected.')
  if (!BAUD_RATES.includes(baud)) throw new Error('That speed is not supported.')
  const next = { port, baud }
  wanted = next
  tries = 0
  await stop()
  // Another request may have come in while the last one was closing.
  if (wanted === next) start()
}

export async function closeSerial(): Promise<void> {
  wanted = null
  const stopping = stop()
  setStatus('off')
  await stopping
}

export function sendSerial(text: string): void {
  if (state.status !== 'connected' || !running?.stdin?.writable) throw new Error('Connect to the board first.')
  running.stdin.write(text)
}

/** Frees a port for an upload. The monitor comes back with releasePort. */
export async function reservePort(port: string): Promise<void> {
  reserved = port
  if (wanted?.port !== port) return
  await stop()
  if (wanted) setStatus('waiting')
}

/** Ends the reservation. Some boards come back on another port after an upload. */
export function releasePort(next: string): void {
  const before = reserved
  reserved = null
  if (!wanted || wanted.port !== before) return
  wanted = { ...wanted, port: next }
  tries = 0
  start()
}
