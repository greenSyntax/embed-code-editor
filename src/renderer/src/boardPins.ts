import type { Board } from '../../shared/api'

/** A row of pins from top to bottom, seen from above. Null leaves a gap. */
export interface Pin {
  label: string
  /** The number used in code, or null for power and other pins that code can't use. */
  number: number | null
}
/** How a pin is shown. The first four are for Arduinos and the Pico, the next four for ESP boards. */
export const KINDS = {
  digital: 'Digital',
  analog: 'Analog',
  good: 'Good to use',
  input: 'Input only',
  careful: 'Startup or serial: careful',
  flash: 'Flash memory: do not use',
  power: 'Power, reset',
  ground: 'Ground'
}
export type Kind = keyof typeof KINDS

export interface BoardDrawing {
  look: 'uno' | 'nano' | 'esp' | 'pico' | 'pi'
  /** Pins that aren't of the first kind in the list. */
  kinds: { usual: Kind; others: Partial<Record<Kind, number[]>> }
  left: (Pin | null)[]
  right: (Pin | null)[]
  /** Names that code can use for pins, such as D4 or A0. */
  names: Record<string, number>
  /** Pins that aren't on the edge of the board. */
  inside: Record<number, string>
  /** What analogRead(0) means, where channels have numbers of their own. */
  analog: number | null
  buses: Record<'Serial' | 'Wire' | 'SPI', Record<string, number>>
}

/** "D4:2" is a pin labeled D4 with number 2, "GND" has no number and "-" is a gap. */
const row = (text: string): (Pin | null)[] => text.split(' ').map((item) => {
  if (item === '-') return null
  const [label, number] = item.split(':')
  return { label: label!, number: number === undefined ? null : Number(number) }
})
const numbered = (prefix: string, first: number, count: number): Record<string, number> =>
  Object.fromEntries(Array.from({ length: count }, (_, index) => [`${prefix}${index}`, first + index]))

const AVR_NAMES = { ...numbered('A', 14, 8), LED_BUILTIN: 13, SS: 10, MOSI: 11, MISO: 12, SCK: 13, SDA: 18, SCL: 19 }
const AVR_BUSES = { Serial: { RX: 0, TX: 1 }, Wire: { SDA: 18, SCL: 19 }, SPI: { MOSI: 11, MISO: 12, SCK: 13 } }

const UNO: BoardDrawing = {
  look: 'uno', kinds: { usual: 'digital', others: { analog: [14, 15, 16, 17, 18, 19] } },
  left: row('- - - - NC IOREF RESET 3V3 5V GND GND VIN - A0:14 A1:15 A2:16 A3:17 A4:18 A5:19'),
  right: row('SCL SDA AREF GND 13:13 12:12 11:11 10:10 9:9 8:8 - 7:7 6:6 5:5 4:4 3:3 2:2 1:1 0:0'),
  names: AVR_NAMES, inside: {}, analog: 14, buses: AVR_BUSES
}
const NANO: BoardDrawing = {
  look: 'nano', kinds: { usual: 'digital', others: { analog: [14, 15, 16, 17, 18, 19, 20, 21] } },
  left: row('D13:13 3V3 AREF A0:14 A1:15 A2:16 A3:17 A4:18 A5:19 A6:20 A7:21 5V RST GND VIN'),
  right: row('D12:12 D11:11 D10:10 D9:9 D8:8 D7:7 D6:6 D5:5 D4:4 D3:3 D2:2 GND RST RX0:0 TX1:1'),
  names: AVR_NAMES, inside: {}, analog: 14, buses: AVR_BUSES
}
const NODEMCU: BoardDrawing = {
  look: 'esp', kinds: { usual: 'good', others: { input: [17], careful: [0, 1, 2, 3, 15], flash: [6, 7, 8, 9, 10, 11] } },
  left: row('A0:17 RSV RSV SD3:10 SD2:9 SD1:8 CMD:11 SD0:7 CLK:6 GND 3V3 EN RST GND VIN'),
  right: row('D0:16 D1:5 D2:4 D3:0 D4:2 3V3 GND D5:14 D6:12 D7:13 D8:15 RX:3 TX:1 GND 3V3'),
  names: {
    D0: 16, D1: 5, D2: 4, D3: 0, D4: 2, D5: 14, D6: 12, D7: 13, D8: 15, D9: 3, D10: 1, RX: 3, TX: 1, A0: 17,
    LED_BUILTIN: 2, SDA: 4, SCL: 5, SS: 15, MOSI: 13, MISO: 12, SCK: 14
  },
  inside: {}, analog: 17,
  buses: { Serial: { RX: 3, TX: 1 }, Wire: { SDA: 4, SCL: 5 }, SPI: { MOSI: 13, MISO: 12, SCK: 14 } }
}
const ESP32: BoardDrawing = {
  look: 'esp', kinds: { usual: 'good', others: { input: [34, 35, 36, 39], careful: [0, 1, 2, 3, 5, 12, 15], flash: [6, 7, 8, 9, 10, 11] } },
  left: row('3V3 EN 36:36 39:39 34:34 35:35 32:32 33:33 25:25 26:26 27:27 14:14 12:12 GND 13:13 9:9 10:10 11:11 5V'),
  right: row('GND 23:23 22:22 TX:1 RX:3 21:21 GND 19:19 18:18 5:5 17:17 16:16 4:4 0:0 2:2 15:15 8:8 7:7 6:6'),
  names: {
    TX: 1, RX: 3, SDA: 21, SCL: 22, SS: 5, MOSI: 23, MISO: 19, SCK: 18, A0: 36, A3: 39, A4: 32, A5: 33, A6: 34, A7: 35,
    A10: 4, A11: 0, A12: 2, A13: 15, A14: 13, A15: 12, A16: 14, A17: 27, A18: 25, A19: 26
  },
  inside: {}, analog: null,
  buses: { Serial: { RX: 3, TX: 1 }, Wire: { SDA: 21, SCL: 22 }, SPI: { MOSI: 23, MISO: 19, SCK: 18 } }
}
const PICO: BoardDrawing = {
  look: 'pico', kinds: { usual: 'digital', others: { analog: [26, 27, 28] } },
  left: row('GP0:0 GP1:1 GND GP2:2 GP3:3 GP4:4 GP5:5 GND GP6:6 GP7:7 GP8:8 GP9:9 GND GP10:10 GP11:11 GP12:12 GP13:13 GND GP14:14 GP15:15'),
  right: row('VBUS VSYS GND 3V3_EN 3V3 VREF GP28:28 GND GP27:27 GP26:26 RUN GP22:22 GND GP21:21 GP20:20 GP19:19 GP18:18 GND GP17:17 GP16:16'),
  names: { A0: 26, A1: 27, A2: 28, LED_BUILTIN: 25, SDA: 4, SCL: 5, SS: 17, MOSI: 19, MISO: 16, SCK: 18 },
  inside: { 25: 'Built-in LED' }, analog: null,
  // Serial goes over USB, not through pins.
  buses: { Serial: {}, Wire: { SDA: 4, SCL: 5 }, SPI: { MOSI: 19, MISO: 16, SCK: 18 } }
}
const PICO_W: BoardDrawing = { ...PICO, names: { ...PICO.names, LED_BUILTIN: 64 }, inside: { 64: 'Built-in LED' } }

/** The header that every full-size Pi and Pi Zero has, with the USB sockets at the bottom. */
export const PI_BOARD: Board = { name: 'Raspberry Pi', fqbn: 'raspberry-pi' }
const PI: BoardDrawing = {
  look: 'pi', kinds: { usual: 'good', others: { careful: [0, 1, 14, 15] } },
  left: row('3V3 GP2:2 GP3:3 GP4:4 GND GP17:17 GP27:27 GP22:22 3V3 GP10:10 GP9:9 GP11:11 GND ID_SD:0 GP5:5 GP6:6 GP13:13 GP19:19 GP26:26 GND'),
  right: row('5V 5V GND GP14:14 GP15:15 GP18:18 GND GP23:23 GP24:24 GND GP25:25 GP8:8 GP7:7 ID_SC:1 GND GP12:12 GND GP16:16 GP20:20 GP21:21'),
  names: {}, inside: {}, analog: null, buses: { Serial: {}, Wire: {}, SPI: {} }
}

const DRAWINGS: Record<string, BoardDrawing> = {
  'arduino:avr:uno': UNO,
  'arduino:avr:nano': NANO,
  'esp8266:esp8266:nodemcu': NODEMCU,
  'esp8266:esp8266:nodemcuv2': NODEMCU,
  'esp32:esp32:esp32': ESP32,
  'rp2040:rp2040:rpipico': PICO,
  'rp2040:rp2040:rpipicow': PICO_W,
  [PI_BOARD.fqbn]: PI
}
export function kindOf({ kinds }: BoardDrawing, { label, number }: Pin): Kind {
  if (number === null) return label === 'GND' ? 'ground' : 'power'
  const other = Object.entries(kinds.others).find(([, numbers]) => numbers.includes(number))
  return other ? (other[0] as Kind) : kinds.usual
}

export const drawingOf = (board: Board | null | undefined): BoardDrawing | null => (board && DRAWINGS[board.fqbn]) ?? null
