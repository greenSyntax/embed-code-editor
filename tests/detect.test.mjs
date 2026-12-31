import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch } from './launch.mjs'

// A script stands in for the ESP tool, and says what its answer file holds. The Uno is asked with the real avrdude.
const skip = process.platform === 'win32' && 'the stand-ins need macOS or Linux'
const SHARED = join(import.meta.dirname, '..', '.arduino')
const exe = join(import.meta.dirname, '..', 'vendor', 'arduino-cli', `${process.platform}-${process.arch}`, 'arduino-cli')
const CP2102 = { vid: '0x10C4', pid: '0xEA60' }
const NO_ANSWER = 'A fatal error occurred: Failed to connect to Espressif device: No serial data received.'
let temp, events, uno, app, page

const file = (name) => join(temp, name)
const emit = (eventType, address, properties = CP2102, matching_boards) =>
  appendFile(events, JSON.stringify({ eventType, matching_boards, port: { address, protocol: 'serial', properties } }) + '\n')
const button = (name) => page.getByRole('button', { name, exact: true })
const toast = (text) => page.locator('.toast', { hasText: text })
const chip = (text) => writeFile(file('answer'), text)
const calls = async () => (await readFile(file('calls'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean)
const device = (port) => page.locator('li', { has: page.locator('.device:enabled', { hasText: port }) })

before(async () => {
  if (skip) return
  temp = await mkdtemp(join(tmpdir(), 'embed-detect-'))
  events = file('events.json')
  await writeFile(events, '')
  const packages = join(temp, 'arduino', 'data', 'packages')
  const tool = join(packages, 'esp32', 'tools', 'esptool_py', '5.3.1')
  const platform = join(packages, 'esp32', 'hardware', 'esp32', '3.0.0')
  await Promise.all([tool, platform].map((folder) => mkdir(folder, { recursive: true })))
  for (const name of await readdir(join(SHARED, 'data'))) {
    if (name !== 'packages') await symlink(join(SHARED, 'data', name), join(temp, 'arduino', 'data', name))
  }
  for (const name of ['arduino', 'builtin']) await symlink(join(SHARED, 'data', 'packages', name), join(packages, name)).catch(() => {})
  await writeFile(join(platform, 'boards.txt'), 'esp32.name=ESP32 Dev Module\nesp32.build.core=esp32\nesp32s3.name=ESP32S3 Dev Module\nesp32s3.build.core=esp32\n')
  await writeFile(join(platform, 'platform.txt'), 'name=esp32\nversion=3.0.0\n')
  await writeFile(join(tool, 'esptool'), `#!/bin/sh\necho "$@" >> "${file('calls')}"\n[ -f "${file('hang')}" ] && exec sleep 60\ncat "${file('answer')}"\n`, { mode: 0o755 })
  const cli = file('arduino-cli')
  await writeFile(cli, `#!/bin/sh\ncase "$*" in "board list --watch"*) exec tail -n +1 -f "${events}" ;; upload*) echo "$@" >> "${file('uploads')}" ;; esac\nexec "${exe}" "$@"\n`, { mode: 0o755 })
  const root = file('Blink')
  await mkdir(root)
  await writeFile(join(root, 'Blink.ino'), 'void setup() {}\nvoid loop() {}\n')
  ;({ app, page } = await launch(temp, root, { EMBED_ARDUINO_CLI: cli, EMBED_ARDUINO_DATA: join(temp, 'arduino') }))
  await button('Arduino Uno').waitFor()
})

after(async () => {
  uno?.kill()
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {})
  if (temp) await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

test('stops before sending an Uno program to an ESP32, and offers the right board', { skip }, async () => {
  await chip('Chip type:          ESP32-D0WD-V3 (revision v3.1)')
  await emit('add', '/dev/cu.esp')
  await page.locator('.toolbar', { hasText: 'esp' }).waitFor()
  await button('Flush').click()
  await toast('Your board is ESP32, but Arduino Uno is chosen.').waitFor()
  await page.locator('.status', { hasText: 'Wrong board' }).waitFor()
  await assert.rejects(readFile(file('uploads')), /ENOENT/)
  await button('Run').click()
  await toast('Your board is ESP32').waitFor()
  await assert.rejects(readFile(file('uploads')), /ENOENT/)
  if (process.env.SCREENSHOT_DETECT) await page.screenshot({ path: `${process.env.SCREENSHOT_DETECT}-wrong.png` })
  await button('Use ESP32 Dev Module').click()
  await toast('Found ESP32. Using ESP32 Dev Module').waitFor()
  await page.locator('.toolbar', { hasText: 'ESP32 Dev Module' }).waitFor()
  assert.equal(await page.locator('.status', { hasText: 'Wrong board' }).count(), 0)
  // The list now shows the board's name instead of its USB chip.
  await button('Devices').click()
  await device('/dev/cu.esp').getByText('ESP32', { exact: true }).waitFor()
})

/** Messages stay for a while, so one from before could be taken for a new one. */
const noToasts = async () => {
  while (await page.locator('.toast').count()) await page.locator('.toast').first().getByRole('button', { name: 'Dismiss' }).click({ timeout: 1000 }).catch(() => {})
}

test('detects a board with one click and chooses it', { skip }, async () => {
  await noToasts()
  await chip('Chip type:          ESP32-S3 (QFN56) (revision v0.2)')
  await device('/dev/cu.esp').getByRole('button', { name: 'Detect board' }).click()
  await toast('Found ESP32-S3. Using ESP32S3 Dev Module').waitFor()
  if (process.env.SCREENSHOT_DETECT) await page.screenshot({ path: `${process.env.SCREENSHOT_DETECT}-devices.png` })
  // From Boards too, where people look when they don't know the name.
  await chip('Chip is ESP32-PICO-D4 (revision v1.0)')
  await button('Boards').click()
  if (process.env.SCREENSHOT_DETECT) await page.screenshot({ path: `${process.env.SCREENSHOT_DETECT}-boards.png` })
  await noToasts()
  await button('Detect').click()
  await toast('Found ESP32. Using ESP32 Dev Module').waitFor()
})

test('says which package to install when the board has none', { skip }, async () => {
  await chip('Chip is ESP8266EX')
  await button('Detect').click()
  await toast('Found ESP8266. Install its board package').waitFor()
  assert.equal(await page.locator('.sidebar .search input').inputValue(), 'ESP8266')
  await page.locator('.sidebar .search input').fill('')
})

test('forgets the name when the board is unplugged', { skip }, async () => {
  await button('Devices').click()
  await device('/dev/cu.esp').getByText('ESP8266', { exact: true }).waitFor()
  await emit('remove', '/dev/cu.esp')
  await page.locator('.device:disabled').waitFor()
  await emit('add', '/dev/cu.esp')
  await device('/dev/cu.esp').getByText('CP210x').waitFor()
})

test('says what to do when nothing answers', { skip }, async () => {
  await chip(NO_ANSWER)
  await device('/dev/cu.esp').getByRole('button', { name: 'Detect board' }).click()
  await toast("The board didn't answer. Hold its BOOT").waitFor({ timeout: 20_000 })
  await emit('remove', '/dev/cu.esp')
})

test('recognizes an Uno copy behind a common USB chip, and asks it only once', { skip }, async () => {
  uno = spawn('python3', ['-I', join(import.meta.dirname, 'fake-uno.py'), file('flash.bin')], { stdio: ['ignore', 'pipe', 'inherit'] })
  const port = String(await new Promise((resolve) => uno.stdout.once('data', resolve))).trim()
  await emit('add', port, { vid: '0x1A86', pid: '0x7523' })
  await device(port).getByRole('button', { name: 'Detect board' }).click()
  await toast('Found Arduino Uno').waitFor({ timeout: 20_000 })
  await page.locator('.toolbar', { hasText: 'Arduino Uno' }).waitFor()
  const before = (await calls()).length
  await button('Run').click()
  await toast('Uploaded to Arduino Uno').waitFor({ timeout: 50_000 })
  assert.equal((await calls()).length, before)
  await emit('remove', port, { vid: '0x1A86', pid: '0x7523' })
})

test('Stop works while the board is being asked', { skip }, async () => {
  await emit('add', '/dev/cu.other')
  await device('/dev/cu.other').locator('.device').click()
  await writeFile(file('hang'), '')
  const before = (await calls()).length
  await button('Run').click()
  for (let i = 0; i < 50 && (await calls()).length === before; i++) await page.waitForTimeout(100)
  // Detecting must wait its turn, and not take the port from what is running.
  await device('/dev/cu.other').getByRole('button', { name: 'Detect board' }).click()
  await toast('already running').waitFor()
  await button('Stop').click()
  await page.locator('.status', { hasText: 'stopped' }).waitFor()
  await button('Run').waitFor()
})
