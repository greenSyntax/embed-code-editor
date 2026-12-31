import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch } from './launch.mjs'

const SHARED = join(import.meta.dirname, '..', '.arduino', 'data')
/** Boards from packages that may not be installed. Only their names matter here, because nothing is compiled. */
const BOARDS = {
  esp8266: 'nodemcuv2.name=NodeMCU 1.0 (ESP-12E Module)',
  esp32: 'esp32.name=ESP32 Dev Module',
  rp2040: 'rpipico.name=Raspberry Pi Pico'
}
const CODE = `#include "motor.h"
#include <SoftwareSerial.h>
#define BUTTON_PIN 2
const int ledPin = 13, spare = 99;
const byte segments[] = {4, 5};
int sensor = A0;
// digitalWrite(7, HIGH);
SoftwareSerial gps(10, 11);

void setup() {
  Serial.begin(9600);
  Serial.println("pinMode(8, OUTPUT)");
  pinMode(ledPin, OUTPUT);
  pinMode(BUTTON_PIN, INPUT_PULLUP);
  for (int i = 0; i < 2; i++) pinMode(segments[i], OUTPUT);
}

void loop() {
  digitalWrite(ledPin, digitalRead(BUTTON_PIN));
  analogRead(sensor);
  analogRead(1);
}
`
let temp, app, page
const button = (name) => page.getByRole('button', { name, exact: true })
const useBoard = async (name, fqbn) => {
  await page.evaluate((board) => window.embed.chooseBoard(board), { name, fqbn })
  await page.reload()
  await page.locator('.view-line').first().waitFor()
  await button('Visualization').click()
}
/** What the list says, as { pin: 'name role' }. */
const list = () => page.locator('.pin-list li').evaluateAll((items) => Object.fromEntries(items.map((item) => [
  item.querySelector('strong').textContent, [...item.querySelector('span').childNodes].map((node) => node.textContent).join(' ').trim()
])))
const until = async (check) => {
  for (let i = 0; i < 50; i++) {
    if (await check()) return
    await page.waitForTimeout(100)
  }
  assert.fail(`never true: ${check}`)
}
const shot = (name) => process.env.SCREENSHOT_PINS && page.screenshot({ path: `${process.env.SCREENSHOT_PINS}-${name}.png` })

before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'embed-pins-'))
  const root = join(temp, 'Blink')
  await mkdir(root)
  await writeFile(join(root, 'Blink.ino'), CODE)
  // Never opened in a tab, and still read.
  await writeFile(join(root, 'motor.h'), '#pragma once\nconst int motorPin = 9;\n')
  const data = join(temp, 'arduino', 'data')
  for (const [name, boards] of Object.entries(BOARDS)) {
    const platform = join(data, 'packages', name, 'hardware', name, '1.0.0')
    await mkdir(platform, { recursive: true })
    await writeFile(join(platform, 'boards.txt'), `${boards}\n${boards.split('.')[0]}.build.core=${name}\n`)
    await writeFile(join(platform, 'platform.txt'), `name=${name}\nversion=1.0.0\n`)
  }
  for (const name of await readdir(SHARED)) if (name !== 'packages') await symlink(join(SHARED, name), join(data, name))
  await symlink(join(SHARED, 'packages', 'arduino'), join(data, 'packages', 'arduino'))
  ;({ app, page } = await launch(temp, root, { EMBED_ARDUINO_DATA: join(temp, 'arduino') }))
  await button('Arduino Uno').waitFor()
})

after(async () => {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {})
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

test('shows which variable uses each pin', async () => {
  await button('Visualization').click()
  await page.locator('.pin-list li').first().waitFor()
  assert.deepEqual(await list(), {
    0: 'Serial RX', 1: 'Serial TX', 2: 'BUTTON_PIN Input', 4: 'segments[0] Output', 5: 'segments[1] Output',
    9: 'motorPin', 10: 'gps Input', 11: 'gps Output', 13: 'ledPin Output', A0: 'sensor Input', A1: 'Input'
  })
  // The name is drawn next to its pin.
  const row = page.locator('.pins.right li', { hasText: 'ledPin' })
  assert.match(await row.innerText(), /13/)
  assert.equal(await page.locator('.pins li[data-used="true"]').count(), 11)
  await shot('uno')
})

test('goes to the code of a pin', async () => {
  await page.locator('.pins button', { hasText: 'motorPin' }).click()
  await page.locator('.tab[data-active="true"]', { hasText: 'motor.h' }).waitFor()
  await page.getByLabel('File details').getByText('Line 2:').waitFor()
})

test('follows changes while typing', async () => {
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End')
  await page.keyboard.type('const int fanPin = 6;\nconst int farPin = 70;\n')
  await until(async () => (await list())[6] === 'fanPin')
  assert.equal((await list())[70], 'farPin This board has no such pin')
})

test('draws other boards, with their own pin names', async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('menu', 'save'))
  await page.locator('.dot').waitFor({ state: 'detached' })
  await writeFile(join(temp, 'Blink', 'motor.h'), 'const int lamp = D4;\nconst int gate = 5;\nvoid use() { digitalWrite(lamp, HIGH); digitalWrite(gate, HIGH); digitalWrite(LED_BUILTIN, LOW); }\n')
  await useBoard('NodeMCU 1.0 (ESP-12E Module)', 'esp8266:esp8266:nodemcuv2')
  await until(async () => /lamp/.test((await list()).D4))
  assert.match((await list()).D1, /gate/)
  assert.match((await list()).RX, /Serial RX/)
  await shot('nodemcu')
  for (const [name, fqbn, pin, wanted] of [
    ['ESP32 Dev Module', 'esp32:esp32:esp32', '5', /gate/],
    ['Raspberry Pi Pico', 'rp2040:rp2040:rpipico', 'GP5', /gate/],
    ['Arduino Nano', 'arduino:avr:nano', 'D5', /gate/]
  ]) {
    await useBoard(name, fqbn)
    await until(async () => wanted.test((await list())[pin]))
    await shot(name.split(' ')[1])
  }
})

test('warns about ESP32 pins that cause trouble', async () => {
  await writeFile(join(temp, 'Blink', 'motor.h'), 'void use() { pinMode(34, OUTPUT); pinMode(35, INPUT); pinMode(9, OUTPUT); pinMode(12, OUTPUT); pinMode(23, OUTPUT); }\n')
  await useBoard('ESP32 Dev Module', 'esp32:esp32:esp32')
  await until(async () => (await list())[23])
  const pins = await list()
  assert.match(pins[34], /input only/)
  assert.match(pins[9], /memory/)
  assert.match(pins[12], /starting/)
  for (const fine of [23, 35, 'TX']) assert.doesNotMatch(pins[fine], /input only|memory|starting/)
  await writeFile(join(temp, 'Blink', 'motor.h'), 'const int gate = 5;\nvoid use() { digitalWrite(gate, HIGH); }\n')
})

test('still lists the pins of a board without a drawing', async () => {
  await useBoard('Arduino Mega or Mega 2560', 'arduino:avr:mega')
  await page.getByText('no drawing of this board yet').waitFor()
  await until(async () => /gate/.test((await list())[5]))
  assert.equal(await page.locator('.pins').count(), 0)
})
