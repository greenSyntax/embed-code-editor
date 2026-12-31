import type { SerialState } from '../../shared/api'

// Keeps the log from the board, so it is still there when another tab is open.

export interface LogLine {
  id: number
  time: number
  sent: boolean
  text: string
}
interface Log {
  lines: LogLine[]
  /** The line that is still arriving. */
  last: LogLine | null
}

const MAX_LINES = 20_000
/** Splits endless text without line breaks, such as noise from a wrong speed. */
const MAX_LENGTH = 2000

let log: Log = { lines: [], last: null }
let state: SerialState = { status: 'off', port: null, baud: null, error: null }
let nextId = 0
const listeners = new Set<() => void>()
const changed = (): void => listeners.forEach((listener) => listener())

export const serialLog = (): Log => log
export const serialStatus = (): SerialState => state
export function onSerialChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const newLine = (text: string, sent = false): LogLine => ({ id: nextId++, time: Date.now(), sent, text })
const keep = (lines: LogLine[]): LogLine[] => (lines.length > MAX_LINES ? lines.slice(-MAX_LINES) : lines)

/** Removes color codes, which ESP32 boards send, and carriage returns. */
export const cleanLine = (text: string): string => text.replace(/\x1b\[[0-9;]*[A-Za-z]|\r/g, '')

export function addSerialText(text: string): void {
  const added: LogLine[] = []
  let { last } = log
  const parts = text.split('\n')
  parts.forEach((part, index) => {
    if (part) last = last ? { ...last, text: last.text + part } : newLine(part)
    while (last && last.text.length > MAX_LENGTH) {
      added.push({ ...last, text: last.text.slice(0, MAX_LENGTH) })
      last = newLine(last.text.slice(MAX_LENGTH))
    }
    if (index < parts.length - 1) {
      added.push(last ?? newLine(''))
      last = null
    }
  })
  log = { lines: added.length ? keep([...log.lines, ...added]) : log.lines, last }
  changed()
}

export function addSentText(text: string): void {
  log = { ...log, lines: keep([...log.lines, newLine(text, true)]) }
  changed()
}

export function clearSerialLog(): void {
  log = { lines: [], last: null }
  changed()
}

/** True after pressing Disconnect, so the monitor doesn't connect again by itself. */
let leftAlone = false
export const leaveAlone = (value: boolean): void => { leftAlone = value }

/** Starts listening without being asked, unless it already is or the person disconnected. True if it did. */
export async function connectByItself(port: string, baud: number): Promise<boolean> {
  // The page may have just loaded and not know the state yet.
  const { status } = await window.embed.serialState()
  if (status !== 'off' || leftAlone) return false
  await window.embed.openSerial(port, baud)
  return true
}

function setState(next: SerialState): void {
  state = next
  changed()
}
window.embed.onSerialText(addSerialText)
window.embed.onSerialState(setState)
void window.embed.serialState().then(setState)
