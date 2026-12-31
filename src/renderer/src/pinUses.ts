import type { BoardDrawing } from './boardPins'

// Reads a sketch's code to find which variable is used for which pin. It can't know what is wired to the board.

export interface Source {
  path: string
  text: string
}
export interface PinUse {
  number: number
  /** Variables, or what uses the pin when it has no variable of its own. */
  names: string[]
  /** What the code does with it, such as Output. */
  roles: string[]
  path: string
  line: number
  column: number
}
type Names = Pick<BoardDrawing, 'names' | 'analog' | 'buses'>

const NONE: Names = { names: {}, analog: null, buses: { Serial: {}, Wire: {}, SPI: {} } }
const IN = 'Input'
const OUT = 'Output'

/** Functions that take pins: the role of each argument, or null where it isn't a pin. */
const CALLS: Record<string, (string | null)[]> = {
  digitalWrite: [OUT], analogWrite: [OUT], tone: [OUT], noTone: [OUT], dacWrite: [OUT],
  ledcAttachPin: [OUT], ledcAttach: [OUT], ledcAttachChannel: [OUT], shiftOut: [OUT, OUT],
  digitalRead: [IN], analogRead: [IN], pulseIn: [IN], pulseInLong: [IN], touchRead: [IN], digitalPinToInterrupt: [IN], shiftIn: [IN, OUT]
}
/** The same for objects from common libraries, as in DHT sensor(4, DHT22). */
const OBJECTS: Record<string, (string | null)[]> = {
  SoftwareSerial: [IN, OUT], DHT: ['Sensor'], OneWire: ['Sensor'], Adafruit_NeoPixel: [null, OUT],
  NewPing: [OUT, IN], Ultrasonic: [OUT, IN], Stepper: [null, OUT, OUT, OUT, OUT],
  LiquidCrystal: Array<string>(11).fill('Display')
}

/** Blanks out comments and text in quotes, and keeps every position the same. */
const codeOnly = (text: string): string =>
  text.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, (part) => part.replace(/[^\n]/g, ' '))

/** Splits at commas that aren't inside brackets. */
export function split(text: string): string[] {
  const parts = ['']
  let depth = 0
  for (const char of text) {
    if ('([{'.includes(char)) depth++
    if (')]}'.includes(char)) depth--
    if (char === ',' && depth === 0) parts.push('')
    else parts[parts.length - 1] += char
  }
  return parts.map((part) => part.trim())
}

/** What is inside the bracket that opens at a position. */
export function inside(code: string, start: number): string {
  let depth = 0
  for (let end = start; end < code.length; end++) {
    if (code[end] === '(') depth++
    if (code[end] === ')' && --depth === 0) return code.slice(start + 1, end)
  }
  return ''
}

/** Every variable and #define with a starting value. Lists get one entry for each item. */
function valuesIn(code: string): Map<string, string> {
  const values = new Map<string, string>()
  const add = (name: string, value: string): void => { if (!values.has(name)) values.set(name, value.trim()) }
  for (const [, name, value] of code.matchAll(/^[ \t]*#[ \t]*define[ \t]+(\w+)[ \t]+(\S.*)$/gm)) add(name!, value!)
  // Not after "(", because the counter of a loop is not a pin.
  for (const [, list] of code.matchAll(/(?<!\(\s*)\b(?:int|byte|short|long|word|char|auto|u?int(?:8|16|32)_t|gpio_num_t|pin_size_t)\s+(\w+\s*(?:\[[^\]]*\]\s*)?=[^;]*);/g)) {
    for (const part of split(list!)) {
      const [, name, value] = /^(\w+)\s*(?:\[[^\]]*\]\s*)?=\s*([\s\S]+)$/.exec(part) ?? []
      if (!name || !value) continue
      if (value.startsWith('{')) split(value.slice(1, value.lastIndexOf('}'))).forEach((item, index) => add(`${name}[${index}]`, item))
      else add(name, value)
    }
  }
  return values
}

export function pinUses(sources: Source[], board: Names = NONE): PinUse[] {
  const files = sources.map(({ path, text }) => ({ path, code: codeOnly(text) }))
  const values = valuesIn(files.map((file) => file.code).join('\n'))
  const uses = new Map<number, PinUse>()

  const numberOf = (text: string, depth = 0): number | null => {
    const value = text.trim().replace(/^\(([^()]*)\)$/, '$1').trim()
    if (/^(0x[\da-f]+|\d+)u?$/i.test(value)) return Number(value.replace(/u$/i, ''))
    const gpio = /^GPIO_NUM_(\d+)$/.exec(value)
    if (gpio) return Number(gpio[1])
    if (depth > 5) return null
    if (values.has(value)) return numberOf(values.get(value)!, depth + 1)
    return Object.hasOwn(board.names, value) ? board.names[value]! : null
  }
  const add = (number: number, name: string | null, role: string | null, path: string, code: string, index: number): void => {
    const before = code.slice(0, index).split('\n')
    const use = uses.get(number) ?? { number, names: [], roles: [], path, line: before.length, column: before.at(-1)!.length + 1 }
    if (name && !use.names.includes(name)) use.names.push(name)
    if (role && !use.roles.includes(role)) use.roles.push(role)
    uses.set(number, use)
  }
  /** Adds an argument. A list with a counter, as in pins[i], stands for all of its items. */
  const argument = (text: string, role: string | null, owner: string | null, analog: boolean, path: string, code: string, index: number): void => {
    const list = /^(\w+)\s*\[(.+)\]$/.exec(text)
    const items = list
      ? [...values.keys()].filter((name) => numberOf(list[2]!) === null ? name.startsWith(`${list[1]}[`) : name === `${list[1]}[${numberOf(list[2]!)}]`)
      : [text]
    for (const item of items) {
      let number = numberOf(item)
      if (number === null) continue
      if (analog && board.analog !== null && number < 8) number += board.analog
      add(number, values.has(item) ? item : owner, role, path, code, index)
    }
  }

  for (const { path, code } of files) {
    for (const found of code.matchAll(/\b(\w+)\s*\(/g)) {
      const name = found[1]!
      const parts = (): string[] => split(inside(code, found.index + found[0].length - 1))
      if (name === 'pinMode') {
        const [pin, mode = ''] = parts()
        argument(pin!, /OUTPUT/.test(mode) ? OUT : /INPUT/.test(mode) ? IN : null, null, false, path, code, found.index)
      } else if (Object.hasOwn(CALLS, name)) {
        const given = parts()
        CALLS[name]!.forEach((role, index) => { if (given[index]) argument(given[index], role, null, name === 'analogRead', path, code, found.index) })
      }
    }
    // Objects: Servo arm; arm.attach(9), or DHT sensor(4, DHT22).
    for (const found of code.matchAll(/\b(\w+)\s*\.\s*attach\s*\(/g)) {
      argument(split(inside(code, found.index + found[0].length - 1))[0]!, OUT, found[1]!, false, path, code, found.index)
    }
    for (const found of code.matchAll(/\b(\w+)\s+(\w+)\s*\(/g)) {
      if (!Object.hasOwn(OBJECTS, found[1]!)) continue
      const given = split(inside(code, found.index + found[0].length - 1))
      OBJECTS[found[1]!]!.forEach((role, index) => { if (role && given[index]) argument(given[index], role, found[2]!, false, path, code, found.index) })
    }
    for (const bus of ['Serial', 'Wire', 'SPI'] as const) {
      const found = new RegExp(`\\b${bus}\\s*\\.\\s*begin\\s*\\(`).exec(code)
      if (!found) continue
      const [sda, scl] = bus === 'Wire' ? split(inside(code, found.index + found[0].length - 1)).map((item) => numberOf(item)) : []
      const pins = typeof sda === 'number' && typeof scl === 'number' ? { SDA: sda, SCL: scl } : board.buses[bus]
      for (const [part, number] of Object.entries(pins)) add(number, `${bus} ${part}`, null, path, code, found.index)
    }
  }
  // A variable called ledPin or BUTTON_PIN is for a pin, even if only a library uses it.
  for (const name of values.keys()) {
    if (!/^pins?(?![a-z])|[a-z\d]Pins?\b|(^|_)PINS?(_|\b)|[A-Z\d]PIN\b/.test(name)) continue
    const number = numberOf(name)
    if (number === null) continue
    const home = files.find(({ code }) => new RegExp(`\\b${name.replace(/\[.*/, '')}\\b`).test(code))!
    add(number, name, null, home.path, home.code, home.code.search(new RegExp(`\\b${name.replace(/\[.*/, '')}\\b`)))
  }
  return [...uses.values()].sort((a, b) => a.number - b.number)
}
