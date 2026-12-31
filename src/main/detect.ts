import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Board, DetectedBoard, Device } from '../shared/api'
import { findBoard } from './boards'
import { deviceState, nameDevice } from './devices'
import { oneAtATime, runProgram, wasStopped } from './runner'
import { arduinoTools } from './tools'

// A USB chip such as CP210x only says how a board is connected. To learn which board it is, ask its processor.
// This restarts the board, but writes nothing to it.

/** USB chips that ESP boards use: Silicon Labs, WCH, FTDI and Espressif's own. */
const ESP_USB = ['10c4', '1a86', '0403', '303a']
const PICO_USB = '2e8a'
/** A board that works for most boards with each processor. The exact model can't be read. */
const GENERAL_BOARDS: Record<string, string> = {
  ESP8266: 'esp8266:esp8266:nodemcuv2',
  ESP32: 'esp32:esp32:esp32',
  'ESP32-S2': 'esp32:esp32:esp32s2',
  'ESP32-S3': 'esp32:esp32:esp32s3',
  'ESP32-C3': 'esp32:esp32:esp32c3',
  'ESP32-C5': 'esp32:esp32:esp32c5',
  'ESP32-C6': 'esp32:esp32:esp32c6',
  'ESP32-H2': 'esp32:esp32:esp32h2',
  'ESP32-P4': 'esp32:esp32:esp32p4',
  'Raspberry Pi Pico': 'rp2040:rp2040:rpipico',
  'Arduino Uno': 'arduino:avr:uno'
}
/** Families whose upload tools can't talk to each other's boards. */
const FAMILIES = ['avr', 'esp32', 'esp8266']
const family = (fqbn: string): string => fqbn.split(':')[1] ?? ''
const vendor = (device: Device): string => device.usbId?.split(':')[0] ?? ''

/** The family in a full chip name: ESP32-D0WD-V3 is an ESP32, and ESP32-S3 (QFN56) is an ESP32-S3. */
const chipFamily = (text: string): string =>
  /^ESP8266/.test(text) ? 'ESP8266' : (/^ESP32-(?:S|C|H|P)\d+(?![\w])/.exec(text)?.[0] ?? 'ESP32')

/** Reads the chip from what an ESP tool printed, whether or not it worked. */
export function chipIn(text: string): string | null {
  const found = /This chip is (ESP[\w-]+)/i.exec(text) ?? /Chip (?:type:|is)\s+(ESP[\w-]+)/i.exec(text)
  return found && chipFamily(found[1]!.toUpperCase())
}

/** The newest version of something that comes with a board package. */
async function installed(...parts: string[]): Promise<string | null> {
  const folder = join(arduinoTools().env.ARDUINO_DIRECTORIES_DATA!, 'packages', ...parts)
  const versions = await readdir(folder).catch(() => [])
  const last = versions.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop()
  return last ? join(folder, last) : null
}

const exe = process.platform === 'win32' ? '.exe' : ''

/** The ESP32 package has the tool as a program. The ESP8266 package has an older one, written in Python. */
async function espTool(): Promise<{ program: string; first: string[]; env: NodeJS.ProcessEnv; command: string } | null> {
  const { env } = arduinoTools()
  const own = await installed('esp32', 'tools', 'esptool_py')
  if (own && existsSync(join(own, `esptool${exe}`))) return { program: join(own, `esptool${exe}`), first: [], env, command: 'chip-id' }
  const [platform, python] = await Promise.all([installed('esp8266', 'hardware', 'esp8266'), installed('esp8266', 'tools', 'python3')])
  if (!platform || !python) return null
  const tools = join(platform, 'tools')
  return {
    program: join(python, `python3${exe}`),
    first: [join(tools, 'esptool', 'esptool.py')],
    env: { ...env, PYTHONPATH: join(tools, 'pyserial') },
    command: 'chip_id'
  }
}

/** Ports where no ESP chip answered, so Run doesn't ask again each time. Forgotten when the board is unplugged. */
const notEsp = new Set<string>()
export function forgetDetected(port: string): void { notEsp.delete(port) }

async function askEsp(port: string): Promise<string | null> {
  const tool = await espTool()
  if (!tool) return null
  const { out, err } = await runProgram(
    tool.program, [...tool.first, '--port', port, '--connect-attempts', '2', tool.command], tool.env, 12_000
  )
  const chip = chipIn(`${out}\n${err}`)
  if (chip) nameDevice(port, chip)
  // A port that is in use says nothing about the board.
  else if (!wasStopped() && /connect/i.test(out + err) && !/busy|could not open|denied/i.test(out + err)) notEsp.add(port)
  return chip
}

/** True if an Uno's bootloader answers. Reading the processor's signature changes nothing. */
async function isUno(port: string): Promise<boolean> {
  const tool = await installed('arduino', 'tools', 'avrdude')
  if (!tool) return false
  const { code } = await runProgram(
    join(tool, 'bin', `avrdude${exe}`),
    ['-C', join(tool, 'etc', 'avrdude.conf'), '-q', '-q', '-p', 'atmega328p', '-c', 'arduino', '-b', '115200', '-P', port],
    arduinoTools().env, 8000
  )
  return code === 0
}

async function describe(name: string): Promise<DetectedBoard> {
  const fqbn = GENERAL_BOARDS[name]
  return { name, board: fqbn ? await findBoard(fqbn) : null }
}

function connected(port: string): Device {
  const device = deviceState().devices.find((item) => item.connected && item.address === port)
  if (!device) throw new Error('That device is no longer connected.')
  return device
}

/** Finds out which board is connected. Calls `reserve` before using the port. */
export const detectBoard = (port: string, reserve: () => Promise<void>): Promise<DetectedBoard> =>
  oneAtATime(async () => {
    const device = connected(port)
    if (device.board) return { name: device.board.name, board: device.board }
    if (device.drive || vendor(device) === PICO_USB) return describe('Raspberry Pi Pico')
    await reserve()
    if (ESP_USB.includes(vendor(device))) {
      const chip = await askEsp(port)
      if (chip) return describe(chip)
    }
    if (await isUno(port)) {
      nameDevice(port, 'Arduino Uno')
      return describe('Arduino Uno')
    }
    if (ESP_USB.includes(vendor(device)) && !(await espTool())) {
      throw new Error('This could be an ESP board. Install ESP32 or ESP8266 in Boards, then detect it again.')
    }
    throw new Error("The board didn't answer. Hold its BOOT or FLASH button and try again, or look for the name printed on it.")
  })

/** What is really connected, if the chosen board could not be sent anything. Call from inside a build. */
export async function wrongBoard(port: string, chosen: Board): Promise<DetectedBoard | null> {
  const device = connected(port)
  const wanted = family(chosen.fqbn)
  if (device.board) {
    const actual = family(device.board.fqbn)
    return FAMILIES.includes(wanted) && FAMILIES.includes(actual) && wanted !== actual
      ? { name: device.board.name, board: device.board } : null
  }
  // ESP boards' own upload tools say so themselves when the chip is another one.
  if (wanted !== 'avr' || !ESP_USB.includes(vendor(device)) || notEsp.has(port)) return null
  const chip = await askEsp(port)
  return chip ? describe(chip) : null
}

/** Learns from what an upload printed. Returns the board if it was not the chosen one. */
export async function learnFrom(port: string, output: string): Promise<DetectedBoard | null> {
  const chip = chipIn(output)
  if (!chip) return null
  nameDevice(port, chip)
  return /This chip is ESP/i.test(output) ? describe(chip) : null
}
