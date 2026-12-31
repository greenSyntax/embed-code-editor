import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { Device, DeviceState } from '../shared/api'
import { sourceArgs } from './boards'
import { forgetDetected } from './detect'
import { isSetUp, setUpTools } from './cli'
import { arduinoTools, MISSING_TOOLS } from './tools'

interface PortEvent {
  eventType?: string
  port?: {
    address?: string
    protocol?: string
    properties?: { vid?: string; pid?: string; serialNumber?: string }
  }
  matching_boards?: { name?: string; fqbn?: string }[]
}

/** USB vendor IDs found on common boards, for when no installed package recognizes the board. */
const USB_VENDORS: Record<string, string> = {
  '2341': 'Arduino board',
  '2a03': 'Arduino board',
  '303a': 'Espressif ESP32 board',
  '2e8a': 'Raspberry Pi Pico',
  '10c4': 'CP210x USB serial (common on ESP32 and NodeMCU)',
  '1a86': 'CH340 USB serial (common on NodeMCU and Uno clones)',
  '0403': 'FTDI USB serial'
}
/** What the Pico package calls a board in upload mode. */
const PICO_DRIVE = 'UF2_Board'
const RETRY_DELAY = 3000
const SETUP_RETRY_DELAY = 15_000

let watcher: ChildProcess | null = null
let retry: NodeJS.Timeout | undefined
let publish: (state: DeviceState) => void = () => {}
const devices = new Map<string, Device>()
/** What boards turned out to be when they were asked, until they are unplugged. */
const names = new Map<string, string>()
let error: string | null = null

export const deviceState = (): DeviceState => ({ devices: [...devices.values()], error })

/** Remembers what a connected board turned out to be. */
export function nameDevice(address: string, name: string): void {
  names.set(address, name)
  const device = devices.get(address)
  if (!device) return
  devices.set(address, { ...device, name, known: true, likelyBoard: true })
  publish(deviceState())
}

/** Splits a stream of JSON objects that have no separator between them. */
export function jsonObjects(onObject: (text: string) => void): (chunk: string) => void {
  let text = ''
  let depth = 0
  let quoted = false
  let escaped = false
  return (chunk) => {
    for (const char of chunk) {
      if (depth === 0 && char !== '{') continue
      text += char
      if (escaped) escaped = false
      else if (quoted) {
        if (char === '\\') escaped = true
        else if (char === '"') quoted = false
      } else if (char === '"') quoted = true
      else if (char === '{') depth++
      else if (char === '}' && --depth === 0) {
        onObject(text)
        text = ''
      }
    }
  }
}

function apply(event: PortEvent): void {
  const { address, protocol, properties = {} } = event.port ?? {}
  if (address === PICO_DRIVE) {
    if (event.eventType !== 'add') devices.delete(address)
    else devices.set(address, {
      address, name: 'Raspberry Pi Pico', usb: true, likelyBoard: true, usbId: null, serialNumber: null, drive: true, connected: true, known: true, board: null
    })
    return
  }
  if (!address || protocol !== 'serial') return
  if (event.eventType === 'remove') {
    names.delete(address)
    forgetDetected(address)
    const known = devices.get(address)
    // Unplugged boards stay listed as disconnected. Built-in ports just go away.
    if (known?.usb) devices.set(address, { ...known, connected: false })
    else devices.delete(address)
  } else if (event.eventType === 'add') {
    const matches = event.matching_boards ?? []
    const [match] = matches
    const learned = names.get(address)
    const vendor = properties.vid?.toLowerCase().replace(/^0x/, '')
    devices.set(address, {
      address,
      name: learned ?? match?.name ?? (vendor ? (USB_VENDORS[vendor] ?? 'USB serial device') : 'System port'),
      usb: Boolean(vendor),
      likelyBoard: Boolean(matches.length || (vendor && USB_VENDORS[vendor])),
      usbId: vendor ? `${vendor}:${properties.pid?.toLowerCase().replace(/^0x/, '') ?? '?'}` : null,
      serialNumber: properties.serialNumber || null,
      drive: false,
      connected: true,
      known: Boolean(learned ?? match),
      // Several matches mean that boards share a USB ID, so it doesn't say which one this is.
      board: matches.length === 1 && match?.name && match.fqbn ? { name: match.name, fqbn: match.fqbn } : null
    })
  }
}

/** Changes when detection starts or stops, so a late setup doesn't start it again. */
let turn = 0

export function watchDevices(listener: (state: DeviceState) => void): void {
  publish = listener
  if (watcher) return
  clearTimeout(retry)
  const { cli, env } = arduinoTools()
  if (!existsSync(cli)) {
    error = MISSING_TOOLS
    return publish(deviceState())
  }
  if (!isSetUp()) {
    const mine = ++turn
    const again = (): void => { if (turn === mine) watchDevices(publish) }
    void setUpTools().then(again, () => { if (turn === mine) retry = setTimeout(again, SETUP_RETRY_DELAY) })
    return
  }
  const child = spawn(cli, ['board', 'list', '--watch', '--json', ...sourceArgs()], {
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore']
  })
  watcher = child
  // A new watcher reports every port again, so begin with nothing connected.
  for (const [address, device] of devices) {
    if (device.usb) devices.set(address, { ...device, connected: false })
    else devices.delete(address)
  }
  const read = jsonObjects((text) => {
    try {
      apply(JSON.parse(text) as PortEvent)
    } catch {
      return
    }
    error = null
    publish(deviceState())
  })
  child.stdout.setEncoding('utf8').on('data', read)
  const ended = (): void => {
    if (watcher !== child) return
    watcher = null
    error = 'Device detection stopped. Trying again…'
    for (const [address, device] of devices) devices.set(address, { ...device, connected: false })
    publish(deviceState())
    retry = setTimeout(() => watchDevices(publish), RETRY_DELAY)
  }
  child.once('error', ended)
  child.once('close', ended)
}

/** Starts again so that newly installed packages can name connected boards. */
export function restartDevices(): void {
  if (!watcher) return
  stopWatchingDevices()
  watchDevices(publish)
}

export function stopWatchingDevices(): void {
  turn++
  clearTimeout(retry)
  const child = watcher
  watcher = null
  child?.kill()
}
