import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { Device, DeviceState } from '../shared/api'
import { sourceArgs } from './boards'
import { arduinoTools, MISSING_TOOLS } from './tools'

interface PortEvent {
  eventType?: string
  port?: {
    address?: string
    protocol?: string
    properties?: { vid?: string; pid?: string; serialNumber?: string }
  }
  matching_boards?: { name?: string }[]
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

let watcher: ChildProcess | null = null
let retry: NodeJS.Timeout | undefined
let publish: (state: DeviceState) => void = () => {}
const devices = new Map<string, Device>()
let error: string | null = null

export const deviceState = (): DeviceState => ({ devices: [...devices.values()], error })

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
      address, name: 'Raspberry Pi Pico', usb: true, likelyBoard: true, usbId: null, serialNumber: null, drive: true, connected: true
    })
    return
  }
  if (!address || protocol !== 'serial') return
  if (event.eventType === 'remove') {
    const known = devices.get(address)
    // Unplugged boards stay listed as disconnected. Built-in ports just go away.
    if (known?.usb) devices.set(address, { ...known, connected: false })
    else devices.delete(address)
  } else if (event.eventType === 'add') {
    const vendor = properties.vid?.toLowerCase().replace(/^0x/, '')
    devices.set(address, {
      address,
      name: event.matching_boards?.[0]?.name ?? (vendor ? (USB_VENDORS[vendor] ?? 'USB serial device') : 'System port'),
      usb: Boolean(vendor),
      likelyBoard: Boolean(event.matching_boards?.length || (vendor && USB_VENDORS[vendor])),
      usbId: vendor ? `${vendor}:${properties.pid?.toLowerCase().replace(/^0x/, '') ?? '?'}` : null,
      serialNumber: properties.serialNumber || null,
      drive: false,
      connected: true
    })
  }
}

export function watchDevices(listener: (state: DeviceState) => void): void {
  publish = listener
  if (watcher) return
  clearTimeout(retry)
  const { cli, env } = arduinoTools()
  if (!existsSync(cli)) {
    error = MISSING_TOOLS
    return publish(deviceState())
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
  clearTimeout(retry)
  const child = watcher
  watcher = null
  child?.kill()
}
