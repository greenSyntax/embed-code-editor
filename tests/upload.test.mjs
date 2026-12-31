import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch, sketchMenu, startBuild } from './launch.mjs'

// Compiles and uploads with the real tools, to a simulated Arduino Uno on a virtual serial port.
// Only finding devices is replaced, so the tests never touch a board connected to this computer.
const skip = process.platform === 'win32' && 'virtual serial ports need macOS or Linux'
const exe = join(import.meta.dirname, '..', 'vendor', 'arduino-cli', `${process.platform}-${process.arch}`, 'arduino-cli')
const GADGET = { port: { address: '/dev/cu.usbmodemGADGET', protocol: 'serial', properties: { vid: '0x0843', pid: '0x5740' } } }
let temp, root, events, app, page
const boards = []

const emit = (eventType, event) => appendFile(events, JSON.stringify({ eventType, ...event }) + '\n')
const uno = (address) => ({
  matching_boards: [{ name: 'Arduino Uno', fqbn: 'arduino:avr:uno' }],
  port: { address, protocol: 'serial', properties: { vid: '0x2341', pid: '0x0043' } }
})
/** Starts a simulated board and plugs it in. */
async function plugIn(mood = '') {
  const flash = join(temp, `flash-${boards.length}.bin`)
  const child = spawn('python3', ['-I', join(import.meta.dirname, 'fake-uno.py'), flash, mood], { stdio: ['ignore', 'pipe', 'inherit'] })
  boards.push(child)
  const port = String(await new Promise((resolve) => child.stdout.once('data', resolve))).trim()
  await emit('add', uno(port))
  await device(port).waitFor()
  return { port, flash, unplug: async () => { await emit('remove', uno(port)); child.kill() } }
}
const button = (name) => page.getByRole('button', { name, exact: true })
const device = (port) => page.locator('.device:enabled', { hasText: port })
const status = (text) => page.locator('.status', { hasText: text }).waitFor({ timeout: 50_000 })
const toast = (text) => page.locator('.toast', { hasText: text }).waitFor()
const uploaders = (port) => {
  try {
    return execFileSync('pgrep', ['-f', `avrdude.*${port}`], { encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}

async function buildFile(name) {
  const builds = join(temp, 'test profile', 'builds')
  return (await readdir(builds)).map((build) => join(builds, build, name)).find((path) => existsSync(path))
}
/** The program inside a compiled .hex file. */
async function compiled(name = 'Blink.ino.hex') {
  const lines = (await readFile(await buildFile(name), 'utf8')).split('\n')
  return Buffer.concat(lines.filter((line) => line.slice(7, 9) === '00').map((line) => Buffer.from(line.slice(9, 9 + 2 * parseInt(line.slice(1, 3), 16)), 'hex')))
}

before(async () => {
  if (skip) return
  temp = await mkdtemp(join(tmpdir(), 'embed-upload-'))
  events = join(temp, 'events.json')
  await writeFile(events, '')
  const cli = join(temp, 'arduino-cli')
  await writeFile(cli, `#!/bin/sh\ncase "$*" in "board list --watch"*) exec tail -n +1 -f "${events}" ;; esac\nexec "${exe}" "$@"\n`, { mode: 0o755 })
  root = join(temp, 'Blink')
  await mkdir(root)
  await writeFile(join(root, 'Blink.ino'), 'void setup() {\n  pinMode(13, OUTPUT);\n}\n\nvoid loop() {\n  digitalWrite(13, HIGH);\n}\n')
  ;({ app, page } = await launch(temp, root, { EMBED_ARDUINO_CLI: cli }))
  await button('Arduino Uno').waitFor()
})

after(async () => {
  for (const board of boards) board.kill()
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {})
  if (temp) await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

test('asks for a board when none is connected', { skip }, async () => {
  await button('Run').click()
  await toast('Connect your board')
  await page.getByText('Plug in your board').waitFor()
})

test('never picks an unknown USB device by itself', { skip }, async () => {
  await emit('add', GADGET)
  await button('1 device connected').waitFor()
  await sketchMenu(app, 'Upload')
  await toast('Choose the device to use')
  assert.equal(await page.locator('.device[aria-pressed="true"]').count(), 0)
  assert.equal(await page.locator('.status').innerText(), '')
})

test('compiles, then uploads to the only board', { skip }, async () => {
  const { port, flash, unplug } = await plugIn()
  await page.getByRole('button', { name: port.replace('/dev/', ''), exact: true }).waitFor()
  if (process.env.SCREENSHOT_PORTS) await page.screenshot({ path: process.env.SCREENSHOT_PORTS, animations: 'disabled' })
  await startBuild(app, page, 'Upload')
  await status('Uploaded')
  await toast('Uploaded to Arduino Uno')
  if (process.env.SCREENSHOT_UPLOAD) await page.screenshot({ path: process.env.SCREENSHOT_UPLOAD, animations: 'disabled' })
  const program = await compiled()
  assert.ok(program.length > 500)
  assert.deepEqual((await readFile(flash)).subarray(0, program.length), program)
  await unplug()
})

test('Run verifies, then uploads, and shows the current step', { skip }, async () => {
  const { flash, unplug } = await plugIn()
  // Notes every state the toolbar goes through, however short.
  await page.evaluate(() => {
    const actions = document.querySelector('.actions')
    const note = () => {
      const text = [...actions.children].map((item) => item.innerText.trim()).join(' ')
      if (window.steps.at(-1) !== text) window.steps.push(text)
    }
    window.steps = []
    note()
    new MutationObserver(note).observe(actions, { subtree: true, childList: true, characterData: true, attributes: true })
  })
  // A double-click must not start and then stop it.
  await button('Run').dblclick()
  await page.locator('.step', { hasText: 'Verifying…' }).waitFor()
  assert.equal(await page.locator('.toast').count(), 0)
  if (process.env.SCREENSHOT_RUN) await page.screenshot({ path: `${process.env.SCREENSHOT_RUN}-1.png` })
  await page.locator('.step', { hasText: 'Uploading…' }).waitFor({ timeout: 50_000 })
  if (process.env.SCREENSHOT_RUN) await page.screenshot({ path: `${process.env.SCREENSHOT_RUN}-2.png` })
  await status('Uploaded')
  await button('Run').waitFor()
  assert.deepEqual(await page.evaluate(() => window.steps), [
    'Flush Run',
    'Verifying… Stop',
    'Uploading… Stop',
    'Flush Run'
  ])
  assert.ok((await stat(flash)).size)
  await unplug()
})

test('Flush clears the board and leaves the code alone', { skip }, async () => {
  await button('Flush').click()
  await toast('Choose the device to use')
  const { flash, unplug } = await plugIn()
  await page.locator('.view-line').first().click()
  await page.keyboard.press('Home')
  await page.keyboard.type('// draft ')
  const code = await readFile(join(root, 'Blink.ino'), 'utf8')
  if (process.env.SCREENSHOT_FLUSH) await page.screenshot({ path: `${process.env.SCREENSHOT_FLUSH}-1.png`, animations: 'disabled' })
  await button('Flush').click()
  await page.locator('.step', { hasText: 'Flushing…' }).waitFor()
  await status('Flushed')
  await toast('Board cleared')
  if (process.env.SCREENSHOT_FLUSH) await page.screenshot({ path: `${process.env.SCREENSHOT_FLUSH}-2.png`, animations: 'disabled' })
  const program = await compiled('Flush.ino.hex')
  const sent = await readFile(flash)
  assert.deepEqual(sent.subarray(0, program.length), program)
  // The simulated board can't run programs, so this only checks that the EEPROM code was built in.
  const symbols = await readFile(await buildFile('Flush.ino.elf'))
  assert.ok(symbols.includes('eeprom_update_byte'))
  assert.ok(!(await readFile(await buildFile('Blink.ino.elf'))).includes('eeprom_update_byte'))
  // The unsaved text is still there, and still unsaved.
  assert.equal(await readFile(join(root, 'Blink.ino'), 'utf8'), code)
  assert.match(await page.locator('.view-line').first().innerText(), /draft/)
  await page.locator('.dot').waitFor()
  await page.locator('.view-line').first().click()
  for (let i = 0; i < 10 && await page.locator('.dot').count(); i++) await page.keyboard.press('ControlOrMeta+z')
  await unplug()
})

test('uploads to the chosen board when there are several', { skip }, async () => {
  const first = await plugIn()
  const second = await plugIn()
  await button('3 devices connected').waitFor()
  await device(second.port).click()
  await startBuild(app, page, 'Upload')
  await status('Uploaded')
  assert.ok((await stat(second.flash)).size)
  await assert.rejects(stat(first.flash), { code: 'ENOENT' })
  await first.unplug()
  await second.unplug()
})

test('explains why an upload failed', { skip }, async () => {
  const { port, unplug } = await plugIn('garbled')
  await startBuild(app, page, 'Upload')
  await status('Upload failed')
  await toast("The board didn't answer. Check that it is an Arduino Uno")
  if (process.env.SCREENSHOT_UPLOAD_ERROR) await page.screenshot({ path: process.env.SCREENSHOT_UPLOAD_ERROR, animations: 'disabled' })
  const output = await page.locator('.output-body').innerText()
  assert.match(output, /not in sync/)
  assert.doesNotMatch(output, /"stderr"/)
  assert.equal(uploaders(port), '')
  await unplug()
})

test('stops an upload to a board that never answers', { skip }, async () => {
  const { port, unplug } = await plugIn('silent')
  await startBuild(app, page, 'Upload')
  await status('Uploading')
  for (let i = 0; i < 50 && !uploaders(port); i++) await page.waitForTimeout(100)
  assert.notEqual(uploaders(port), '')
  await button('Stop').click()
  await status('Stopped')
  await page.getByText('may not work until you upload again').waitFor()
  assert.equal(uploaders(port), '')
  await unplug()
})

test('does not upload a sketch that fails to compile', { skip }, async () => {
  const { flash, unplug } = await plugIn()
  await page.locator('.view-line').first().click()
  await page.keyboard.type('nonsense ')
  await button('Run').click()
  await status('Build failed')
  await assert.rejects(stat(flash), { code: 'ENOENT' })
  await unplug()
})

test('refuses ports that are not connected', { skip }, async () => {
  await assert.rejects(page.evaluate(() => window.embed.upload('/dev/cu.other')), /no longer connected/)
})
