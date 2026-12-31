import { inside, split, type PinUse, type Source } from './pinUses'

// Reads Python code for a Raspberry Pi to find which variable is used for which pin.

const IN = 'Input'
const OUT = 'Output'

/** GPIO numbers by their place on the header, for code that counts places. */
const PLACES: Record<number, number> = {
  3: 2, 5: 3, 7: 4, 8: 14, 10: 15, 11: 17, 12: 18, 13: 27, 15: 22, 16: 23, 18: 24, 19: 10, 21: 9, 22: 25, 23: 11, 24: 8,
  26: 7, 27: 0, 28: 1, 29: 5, 31: 6, 32: 12, 33: 13, 35: 19, 36: 16, 37: 26, 38: 20, 40: 21
}

/** gpiozero's parts: the pins each one takes, in order, and what it does with them. */
const one = (role: string, ...names: string[]): { names: string[]; role: string } => ({ names, role })
const PARTS: Record<string, { names: string[]; role: string; any?: boolean }> = {
  LED: one(OUT, 'pin'), PWMLED: one(OUT, 'pin'), Buzzer: one(OUT, 'pin'), TonalBuzzer: one(OUT, 'pin'),
  Servo: one(OUT, 'pin'), AngularServo: one(OUT, 'pin'),
  OutputDevice: one(OUT, 'pin'), DigitalOutputDevice: one(OUT, 'pin'), PWMOutputDevice: one(OUT, 'pin'),
  RGBLED: one(OUT, 'red', 'green', 'blue'), TrafficLights: one(OUT, 'red', 'amber', 'green'),
  Motor: one(OUT, 'forward', 'backward', 'enable'), PhaseEnableMotor: one(OUT, 'phase', 'enable'),
  LEDBoard: { names: [], role: OUT, any: true }, LEDBarGraph: { names: [], role: OUT, any: true },
  Button: one(IN, 'pin'), MotionSensor: one(IN, 'pin'), LineSensor: one(IN, 'pin'), LightSensor: one(IN, 'pin'),
  InputDevice: one(IN, 'pin'), DigitalInputDevice: one(IN, 'pin'), RotaryEncoder: one(IN, 'a', 'b'),
  DistanceSensor: one(IN, 'echo', 'trigger')
}

/** Blanks out comments and text in quotes, except names of pins, and keeps every position the same. */
const codeOnly = (text: string): string =>
  text.replace(/#[^\n]*|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, (part) =>
    /^["'](GPIO|BCM|BOARD)\d+["']$/.test(part) ? part : part.replace(/[^\n]/g, ' '))

const listItems = (value: string): string[] | null => (/^[[(][\s\S]*[\])]$/.test(value) ? split(value.slice(1, -1)).filter(Boolean) : null)

/** Every variable with a value. Lists get one entry for each item. */
function valuesIn(code: string): Map<string, string> {
  const values = new Map<string, string>()
  for (const found of code.matchAll(/^[ \t]*(?:self\.)?(\w+)[ \t]*(?::[^=\n]+)?=(?!=)[ \t]*(\[[^\]]*\]|\([^)]*\)|[^\n]+)/gm)) {
    const [, name, value] = found
    if (values.has(name!)) continue
    values.set(name!, value!.trim())
    listItems(value!.trim())?.forEach((item, index) => values.set(`${name}[${index}]`, item))
  }
  return values
}

export function pythonPinUses(sources: Source[]): PinUse[] {
  const files = sources.map(({ path, text }) => ({ path, code: codeOnly(text) }))
  const all = files.map((file) => file.code).join('\n')
  const values = valuesIn(all)
  /** RPi.GPIO can count places on the header instead of GPIO numbers. */
  const byPlace = /\bsetmode\s*\(\s*(?:\w+\.)*BOARD\b/.test(all)
  const uses = new Map<number, PinUse>()

  const numberOf = (text: string, places: boolean, depth = 0): number | null => {
    const value = text.trim().replace(/^self\./, '')
    if (/^\d+$/.test(value)) return places ? (PLACES[Number(value)] ?? null) : Number(value)
    const [, way, number] = /^["'](GPIO|BCM|BOARD)(\d+)["']$/.exec(value) ?? []
    if (way) return way === 'BOARD' ? (PLACES[Number(number)] ?? null) : Number(number)
    const blinka = /^board\.D(\d+)$/.exec(value)
    if (blinka) return Number(blinka[1])
    return depth < 5 && values.has(value) ? numberOf(values.get(value)!, places, depth + 1) : null
  }
  const add = (number: number, name: string | null, role: string | null, path: string, code: string, index: number): void => {
    const before = code.slice(0, index).split('\n')
    const use = uses.get(number) ?? { number, names: [], roles: [], path, line: before.length, column: before.at(-1)!.length + 1 }
    if (name && !use.names.includes(name)) use.names.push(name)
    if (role && !use.roles.includes(role)) use.roles.push(role)
    uses.set(number, use)
  }

  for (const { path, code } of files) {
    const argument = (text: string, places: boolean, role: string | null, owner: string | null, index: number): void => {
      const name = text.trim().replace(/^self\./, '')
      const items = [...values.keys()].filter((key) => key.startsWith(`${name}[`))
      for (const item of items.length ? items : (listItems(name) ?? [name])) {
        const number = numberOf(item, places)
        if (number !== null) add(number, values.has(item) ? item : owner, role, path, code, index)
      }
    }
    /** The variable that a new object is given to. */
    const ownerAt = (index: number): string | null => /(\w+)\s*=\s*(?:\w+\.)*$/.exec(code.slice(Math.max(0, index - 120), index))?.[1] ?? null

    for (const found of code.matchAll(/\b(\w+)\s*\(/g)) {
      const name = found[1]!
      const given = (): string[] => split(inside(code, found.index + found[0].length - 1)).filter(Boolean)
      const before = code.slice(Math.max(0, found.index - 40), found.index)
      if (/\bGPIO\s*\.\s*$/.test(before) && ['setup', 'output', 'input', 'PWM'].includes(name)) {
        const [pin, mode = ''] = given()
        const role = name === 'setup' ? (/\bOUT\b/.test(mode) ? OUT : /\bIN\b/.test(mode) ? IN : null) : name === 'input' ? IN : OUT
        if (pin) argument(pin, byPlace, role, name === 'PWM' ? ownerAt(found.index) : null, found.index)
        // Other libraries have classes with the same names, such as the Button of a window.
      } else if (Object.hasOwn(PARTS, name) && /\bgpiozero\b/.test(code)) {
        const part = PARTS[name]!
        const owner = ownerAt(found.index)
        given().forEach((item, index) => {
          const [, key, value] = /^(\w+)\s*=\s*([\s\S]+)$/.exec(item) ?? []
          const wanted = key ?? part.names[index]
          if (!part.any && !part.names.includes(wanted ?? '')) return
          if (part.any && key) return
          argument(value ?? item, false, wanted === 'trigger' ? OUT : part.role, part.names.length > 1 && owner ? `${owner} ${wanted}` : owner, found.index)
        })
      } else {
        // Adafruit's libraries, as in sensor = adafruit_dht.DHT22(board.D4).
        for (const item of given()) {
          const number = /^(?:\w+\s*=\s*)?(board\.D\d+)$/.exec(item)
          if (number) argument(number[1]!, false, null, ownerAt(found.index), found.index)
        }
      }
    }
    for (const [name, pattern, pins] of [
      ['I2C', /\bSMBus\s*\(|\bboard\.I2C\s*\(/, { SDA: 2, SCL: 3 }],
      ['SPI', /\bSpiDev\s*\(|\bboard\.SPI\s*\(/, { MOSI: 10, MISO: 9, SCLK: 11 }]
    ] as const) {
      const index = code.search(pattern)
      if (index >= 0) for (const [part, number] of Object.entries(pins)) add(number, `${name} ${part}`, null, path, code, index)
    }
  }
  return [...uses.values()].sort((a, b) => a.number - b.number)
}
