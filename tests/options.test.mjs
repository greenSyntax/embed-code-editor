import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch, startBuild } from './launch.mjs'

// A made-up board package with options like those of ESP boards. It compiles with the Arduino AVR compiler,
// and "uploads" by writing down what it was asked to do.
const skip = process.platform === 'win32' && 'the stand-in programs need macOS or Linux'
const SHARED = join(import.meta.dirname, '..', '.arduino')
const exe = join(import.meta.dirname, '..', 'vendor', 'arduino-cli', `${process.platform}-${process.arch}`, 'arduino-cli')
const BOARDS = `menu.wipe=Erase Flash
menu.speed=CPU Frequency
rocket.name=Acme Rocket
rocket.build.mcu=atmega328p
rocket.build.f_cpu=16000000L
rocket.build.board=AVR_UNO
rocket.build.core=arduino:arduino
rocket.build.variant=arduino:standard
rocket.upload.tool=flasher
rocket.upload.protocol=flasher
rocket.menu.speed.fast=Fast
rocket.menu.speed.fast.upload.note=fast
rocket.menu.speed.slow=Slow
rocket.menu.speed.slow.upload.note=slow
rocket.menu.wipe.none=Only Sketch
rocket.menu.wipe.none.upload.erase=keep
rocket.menu.wipe.all=All Flash Contents
rocket.menu.wipe.all.upload.erase=erase_flash
`
const BOARD = { matching_boards: [{ name: 'Acme Rocket', fqbn: 'acme:avr:rocket' }], port: { address: '/dev/cu.acme', protocol: 'serial', properties: { vid: '0x1234', pid: '0x0001' } } }
let temp, uploads, platform, app, page

before(async () => {
  if (skip) return
  temp = await mkdtemp(join(tmpdir(), 'embed-options-'))
  uploads = join(temp, 'uploads.txt')
  platform = join(temp, 'packages', 'user', 'hardware', 'acme', 'avr')
  await mkdir(platform, { recursive: true })
  await symlink(join(SHARED, 'data'), join(temp, 'packages', 'data'))
  await symlink(join(SHARED, 'downloads'), join(temp, 'packages', 'downloads'))
  const flasher = join(temp, 'flasher')
  await writeFile(flasher, `#!/bin/sh\necho "$@" >> "${uploads}"\n`, { mode: 0o755 })
  const sizes = join(temp, 'sizes')
  await writeFile(sizes, `#!/bin/sh
echo ". Variables and constants in RAM (global, static), used 28216 / 80192 bytes (35%)" >&2
echo ". Code in flash (default, ICACHE_FLASH_ATTR), used 238720 / 1048576 bytes (22%)" >&2
`, { mode: 0o755 })
  await writeFile(join(platform, 'boards.txt'), BOARDS)
  await writeFile(join(platform, 'platform.txt'), `name=Acme Boards
version=1.0.0
recipe.hooks.postbuild.1.pattern="${sizes}"
tools.flasher.upload.params.verbose=
tools.flasher.upload.params.quiet=
tools.flasher.upload.pattern="${flasher}" {upload.erase} {upload.note} "{serial.port}" {build.project_name}
`)
  const events = join(temp, 'events.json')
  await writeFile(events, '')
  const cli = join(temp, 'arduino-cli')
  await writeFile(cli, `#!/bin/sh\ncase "$*" in "board list --watch"*) exec tail -n +1 -f "${events}" ;; esac\nexec "${exe}" "$@"\n`, { mode: 0o755 })
  const root = join(temp, 'Blink')
  await mkdir(root)
  await writeFile(join(root, 'Blink.ino'), 'void setup() {}\nvoid loop() {}\n')
  ;({ app, page } = await launch(temp, root, { EMBED_ARDUINO_CLI: cli, EMBED_ARDUINO_DATA: join(temp, 'packages') }))
  await page.getByRole('button', { name: 'Arduino Uno', exact: true }).click()
  await appendFile(events, JSON.stringify({ eventType: 'add', ...BOARD }) + '\n')
  await page.locator('.toolbar', { hasText: 'acme' }).waitFor()
})

after(async () => {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {})
  if (temp) await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const button = (name) => page.getByRole('button', { name, exact: true })
const choose = async (name) => {
  await page.getByLabel('Search boards').fill(name)
  await button(name).click()
  await page.locator('.toolbar', { hasText: name }).waitFor()
  await page.getByLabel('Search boards').fill('')
}
const saved = async () => JSON.parse(await readFile(join(temp, 'test profile', 'settings.json'), 'utf8')).boardOptions
const sent = async () => (await readFile(uploads, 'utf8')).trim().split('\n').at(-1)
const status = (text) => page.locator('.status', { hasText: text }).waitFor({ timeout: 50_000 })

test('shows options only for boards that have them', { skip }, async () => {
  assert.equal(await page.locator('.options').count(), 0)
  await choose('Arduino Nano')
  await page.locator('.options summary', { hasText: 'Options for Arduino Nano' }).click()
  assert.equal(await page.getByLabel('Processor').inputValue(), 'atmega328')
  await choose('Acme Rocket')
  await page.locator('.options summary', { hasText: 'Options for Acme Rocket' }).click()
  assert.deepEqual(await page.getByLabel('CPU Frequency').locator('option').allInnerTexts(), ['Fast', 'Slow'])
  if (process.env.SCREENSHOT_OPTIONS) await page.screenshot({ path: process.env.SCREENSHOT_OPTIONS })
})

test('uses the options when uploading, and remembers them', { skip }, async () => {
  await page.getByLabel('CPU Frequency').selectOption('slow')
  await page.waitForFunction(() => !document.querySelector('.options select').disabled)
  assert.deepEqual(await saved(), { 'acme:avr:rocket': { speed: 'slow' } })
  await startBuild(app, page, 'Upload')
  await status('Uploaded')
  assert.equal(await sent(), 'keep slow /dev/cu.acme Blink.ino')
  assert.match(await page.locator('.output-body').innerText(), /238,720 of 1,048,576 bytes/)
})

test('Flush erases everything, without changing the options', { skip }, async () => {
  await button('Flush').click()
  await status('Flushed')
  assert.equal(await sent(), 'erase_flash slow /dev/cu.acme Flush.ino')
  assert.deepEqual(await saved(), { 'acme:avr:rocket': { speed: 'slow' } })
})

test('refuses options the board does not have', { skip }, async () => {
  for (const [id, value] of [['speed', 'warp'], ['nothing', 'slow'], ['speed', 'slow,wipe=all']]) {
    await assert.rejects(page.evaluate(([a, b]) => window.embed.setBoardOption(a, b), [id, value]), /doesn't have that option/)
  }
})

test('forgets options that a package no longer has', { skip }, async () => {
  await writeFile(join(platform, 'boards.txt'), BOARDS.replaceAll('.slow', '.eco'))
  await choose('Arduino Nano')
  await choose('Acme Rocket')
  await page.getByLabel('CPU Frequency').waitFor({ state: 'attached' })
  assert.deepEqual(await saved(), {})
  await startBuild(app, page, 'Verify')
  await status('Verified')
})
