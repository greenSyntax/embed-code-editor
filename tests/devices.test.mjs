import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch } from './launch.mjs'

// A stand-in for arduino-cli that replays events in the format of "board list --watch --json".
const skip = process.platform === 'win32' && 'the stand-in is a shell script'
const UNO = {
  matching_boards: [{ name: 'Arduino Uno', fqbn: 'arduino:avr:uno' }],
  port: { address: '/dev/cu.usbmodem101', protocol: 'serial', properties: { vid: '0x2341', pid: '0x0043', serialNumber: 'A1{"}' } }
}
const ESP = { port: { address: '/dev/cu.usbserial-0001', protocol: 'serial', properties: { vid: '0x10C4', pid: '0xEA60' } } }
const SYSTEM = { port: { address: '/dev/cu.Bluetooth-Incoming-Port', protocol: 'serial', properties: {} } }
let temp, events, app, page

const emit = (eventType, event) => appendFile(events, JSON.stringify({ eventType, ...event }, null, 2) + '\n')
const row = (text) => page.locator('.device', { hasText: text })
const running = () => {
  try {
    return execFileSync('pgrep', ['-f', events], { encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}

before(async () => {
  if (skip) return
  temp = await mkdtemp(join(tmpdir(), 'embed-devices-'))
  events = join(temp, 'events.json')
  const cli = join(temp, 'arduino-cli')
  await writeFile(cli, `#!/bin/sh\nexec tail -n +1 -f "${events}"\n`, { mode: 0o755 })
  await writeFile(events, '')
  await emit('add', SYSTEM)
  const root = join(temp, 'Blink')
  await mkdir(root)
  await writeFile(join(root, 'Blink.ino'), 'void setup() {}\nvoid loop() {}\n')
  ;({ app, page } = await launch(temp, root, { EMBED_ARDUINO_CLI: cli }))
})

after(async () => {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {})
  if (temp) await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

test('says when nothing is connected and keeps system ports apart', { skip }, async () => {
  await page.getByRole('button', { name: 'No device connected' }).click()
  await page.getByText('Plug in your board').waitFor()
  await page.getByText('Other ports (1)').waitFor()
})

test('shows boards as they are plugged in', { skip }, async () => {
  await emit('add', UNO)
  await emit('add', ESP)
  await page.getByRole('button', { name: '2 devices connected' }).waitFor()
  assert.match(await row('Arduino Uno').innerText(), /usbmodem101[\s\S]*Connected · USB 2341:0043/)
  assert.match(await row('CP210x').innerText(), /usbserial-0001/)
})

test('shows a board as disconnected when unplugged, then connected again', { skip }, async () => {
  await emit('remove', { port: UNO.port })
  await row('Arduino Uno').getByText('Disconnected').waitFor()
  // The only board left is the one uploads go to.
  await page.getByRole('button', { name: 'usbserial-0001', exact: true }).waitFor()
  // The logo is at the right of the name.
  await page.locator('.toolbar .pill span + .lucide-usb').waitFor()
  if (process.env.SCREENSHOT_DEVICES) await page.screenshot({ path: process.env.SCREENSHOT_DEVICES })
  await emit('add', UNO)
  await page.getByRole('button', { name: '2 devices connected' }).waitFor()
})

test('shows a new Pico, which has no serial port', { skip }, async () => {
  const pico = { address: 'UF2_Board', protocol: 'uf2conv', properties: { vid: '0x000a', pid: '0x2e8a' } }
  await emit('add', { port: pico })
  assert.match(await row('Raspberry Pi Pico').innerText(), /^Raspberry Pi Pico\s+Ready for a sketch$/)
  await row('Raspberry Pi Pico').click()
  await page.locator('.toolbar').getByRole('button', { name: 'Pico', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Serial Monitor', exact: true }).click()
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await page.locator('.toast', { hasText: 'Upload a sketch to the Pico first' }).waitFor()
  await emit('remove', { port: pico })
  await row('Raspberry Pi Pico').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: '2 devices connected' }).waitFor()
})

test('restarts detection if it stops', { skip }, async () => {
  process.kill(Number(running().split('\n')[0]))
  await page.getByText('Trying again').waitFor()
  await page.getByRole('button', { name: '2 devices connected' }).waitFor({ timeout: 10_000 })
})

test('leaves nothing running after the app closes', { skip }, async () => {
  assert.notEqual(running(), '')
  await app.close()
  app = null
  for (let i = 0; i < 20 && running(); i++) await new Promise((done) => setTimeout(done, 100))
  assert.equal(running(), '')
})
