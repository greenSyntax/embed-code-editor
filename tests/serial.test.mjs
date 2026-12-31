import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { appendFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { copyConsole, launch, startBuild } from './launch.mjs'

const skip = process.platform === 'win32' && 'the stand-ins need macOS or Linux'
const exe = join(import.meta.dirname, '..', 'vendor', 'arduino-cli', `${process.platform}-${process.arch}`, 'arduino-cli')
let temp, events, app, page, uno, port

const file = (name) => join(temp, name)
const emit = (eventType) => appendFile(events, JSON.stringify({
  eventType,
  matching_boards: [{ name: 'Arduino Uno', fqbn: 'arduino:avr:uno' }],
  port: { address: port, protocol: 'serial', properties: { vid: '0x2341', pid: '0x0043' } }
}) + '\n')
const board = (text) => appendFile(file('board'), text)
const history = async () => (await readFile(file('log'), 'utf8').catch(() => '')).trim().split('\n')
const button = (name) => page.getByRole('button', { name, exact: true })
const status = (text) => page.locator('.serial-status', { hasText: text }).waitFor()
const row = (text) => page.locator('.log-line', { hasText: text })
const rows = () => page.locator('.log-line').allInnerTexts()
const until = async (check, what) => {
  for (let i = 0; i < 60; i++) {
    if (await check()) return
    await page.waitForTimeout(100)
  }
  assert.fail(`Timed out waiting for ${what}`)
}

before(async () => {
  if (skip) return
  temp = await mkdtemp(join(tmpdir(), 'embed-serial-'))
  events = file('events.json')
  await writeFile(events, '')
  await writeFile(file('board'), 'from before connecting\n')
  uno = spawn('python3', ['-I', join(import.meta.dirname, 'fake-uno.py'), file('flash.bin')], { stdio: ['ignore', 'pipe', 'inherit'] })
  port = String(await new Promise((resolve) => uno.stdout.once('data', resolve))).trim()
  const cli = file('arduino-cli')
  await writeFile(cli, `#!/bin/sh
case "$*" in
  "board list --watch"*) exec tail -n +1 -f "${events}" ;;
  monitor*) exec python3 -I "${join(import.meta.dirname, 'fake-monitor.py')}" "${temp}" "$@" ;;
esac
exec "${exe}" "$@"
`, { mode: 0o755 })
  const root = join(temp, 'Blink')
  await mkdir(root)
  await writeFile(join(root, 'Blink.ino'), 'void setup() {\n  Serial.begin(9600);\n}\n\nvoid loop() {\n}\n')
  ;({ app, page } = await launch(temp, root, { EMBED_ARDUINO_CLI: cli }))
  await button('Arduino Uno').waitFor()
})

after(async () => {
  uno?.kill()
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {})
  if (temp) await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

test('asks for a board when none is connected', { skip }, async () => {
  await button('Serial Monitor').click()
  await status('Not connected')
  await button('Connect').click()
  await page.locator('.toast', { hasText: 'Connect your board' }).waitFor()
})

test('shows what the board sends, whole and in pieces', { skip }, async () => {
  await emit('add')
  await page.locator('.device:enabled').waitFor()
  // It connects without a click.
  await status('Connected to')
  assert.match((await history())[0], new RegExp(`--port ${port} --config baudrate=9600$`))
  await page.getByText('The sketch needs Serial.begin(9600)').waitFor()
  await board('[LOG] ready\r\ntemp')
  await row(/^temp$/).waitFor()
  await board('erature 21 °C\n\x1b[0;31m[ERR] sensor lost\x1b[0m\n')
  await row('[ERR] sensor lost').waitFor()
  assert.deepEqual(await rows(), ['[LOG] ready', 'temperature 21 °C', '[ERR] sensor lost'])
})

test('filters to lines that start with a text', { skip }, async () => {
  await board('not a [LOG] line\n  [LOG] fan on\n[LOGS] other\n[LOG] fan off\n')
  await row('fan off').waitFor()
  const filter = page.getByLabel('Filter lines by how they start')
  await filter.fill('[log]')
  assert.deepEqual((await rows()).map((text) => text.trim()), ['[LOG] ready', '[LOG] fan on', '[LOG] fan off'])
  await board('[ERR] hidden\n[LOG] fan on again\n')
  await row('fan on again').waitFor()
  assert.equal(await row('hidden').count(), 0)
  await filter.fill('nothing')
  await page.getByText('No lines start with that text').waitFor()
  await filter.press('Escape')
  await row('hidden').waitFor()
})

test('searches without hiding lines', { skip }, async () => {
  const total = (await rows()).length
  const search = page.getByLabel('Search the log')
  await search.fill('FAN')
  await page.locator('.field [role="status"]', { hasText: /^3$/ }).waitFor()
  assert.equal(await page.locator('.log mark').count(), 3)
  assert.equal((await rows()).length, total)
  await search.press('Enter')
  assert.match(await page.locator('.log-line[data-current="true"]').innerText(), /fan on again/)
  await search.press('Enter')
  assert.match(await page.locator('.log-line[data-current="true"]').innerText(), /fan off/)
  await page.locator('.field [role="status"]', { hasText: '2/3' }).waitFor()
  await page.getByLabel('Filter lines by how they start').fill('[LOG]')
  if (process.env.SCREENSHOT_SERIAL) await page.screenshot({ path: process.env.SCREENSHOT_SERIAL, animations: 'disabled' })
  await button('Move console to the right').click()
  if (process.env.SCREENSHOT_SERIAL_RIGHT) await page.screenshot({ path: process.env.SCREENSHOT_SERIAL_RIGHT, animations: 'disabled' })
  // With enough room, everything is on one row, even while searching.
  const rowsAt = (width) => page.locator('.output').evaluate(async (output, width) => {
    // Set directly, because the app limits the size on small screens, such as GitHub's.
    output.style.width = `${width}px`
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    const items = [...output.querySelector('.serial-bar').children].filter((item) => item.offsetWidth)
    const fits = items.every((item) => item.getBoundingClientRect().right <= output.getBoundingClientRect().right)
    return { width: output.offsetWidth, rows: new Set(items.map((item) => Math.round((item.offsetTop + item.offsetHeight / 2) / 10))).size, fits }
  }, width)
  assert.deepEqual(await rowsAt(513), { width: 513, rows: 1, fits: true })
  if (process.env.SCREENSHOT_SERIAL_ROW) await page.screenshot({ path: process.env.SCREENSHOT_SERIAL_ROW, animations: 'disabled' })
  assert.ok(await page.getByLabel('Search the log').evaluate((input) => input.scrollWidth <= input.clientWidth), 'the search text is not cut off')
  assert.deepEqual(await rowsAt(700), { width: 700, rows: 1, fits: true })
  assert.deepEqual(await rowsAt(320), { width: 320, rows: 2, fits: true })
  await page.locator('.output').evaluate((output) => output.style.removeProperty('width'))
  await button('Move console to the bottom').click()
  await page.getByLabel('Filter lines by how they start').fill('')
  await search.fill('')
})

test('sends text with the chosen line ending', { skip }, async () => {
  const message = page.getByLabel('Message to send')
  await message.fill('led on')
  await message.press('Enter')
  await row('→ led on').waitFor()
  await page.getByLabel('Line ending').selectOption('Both')
  await message.fill('grün')
  await button('Send').click()
  await row('→ grün').waitFor()
  assert.equal(await message.inputValue(), '')
  await until(async () => (await readFile(file('received'), 'utf8').catch(() => '')) === 'led on\ngrün\r\n', 'both messages')
})

test('connects again at a new speed', { skip }, async () => {
  await page.getByLabel('Baud rate').selectOption('115200')
  await until(async () => /baudrate=115200$/.test((await history()).at(-1)), 'the new speed')
  await status('Connected to')
  assert.equal((await history()).filter((line) => line === 'stop').length, 1)
})

test('keeps up with a fast board, and saves the whole log', { skip }, async () => {
  await button('Clear log').click()
  assert.deepEqual(await rows(), [])
  await board(Array.from({ length: 5000 }, (_, i) => `[LOG] reading ${i}\n`).join(''))
  await row(/reading 4999$/).waitFor()
  assert.equal((await rows()).length, 1000)
  await page.getByText('Showing the last 1,000 lines').waitFor({ state: 'attached' })
  const visible = await row(/reading 4999$/).evaluate((line) => {
    const box = line.parentElement.getBoundingClientRect()
    return line.getBoundingClientRect().bottom <= box.bottom + 1
  })
  assert.ok(visible, 'follows the newest line')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, file('saved.txt'))
  await button('Save log').click()
  await page.locator('.toast', { hasText: 'Log saved' }).waitFor()
  const saved = (await readFile(file('saved.txt'), 'utf8')).trim().split('\n')
  assert.equal(saved.length, 5000)
  assert.equal(saved[0], '[LOG] reading 0')
  // Copies lines too old to be on screen, but only those that pass the filter.
  assert.equal(await copyConsole(app, page), await readFile(file('saved.txt'), 'utf8'))
  const filter = page.getByLabel('Filter lines by how they start')
  await filter.fill('[LOG] reading 499')
  assert.equal((await copyConsole(app, page)).trim().split('\n').length, 11)
  await filter.fill('')
})

test('frees the port for an upload, then connects again', { skip }, async () => {
  const before = (await history()).length
  await startBuild(app, page, 'Upload')
  await page.locator('.status', { hasText: 'Uploaded' }).waitFor({ timeout: 50_000 })
  assert.ok((await stat(file('flash.bin'))).size)
  // The sketch uses Serial, so its messages are shown at once.
  await status('Connected to')
  assert.deepEqual((await history()).slice(before).map((line) => line.split(' ')[0]), ['stop', 'start'])
})

test('connects after an upload, unless the person disconnected', { skip }, async () => {
  const run = async () => {
    await button('Run').click()
    await button('Stop').waitFor()
    await page.locator('.status', { hasText: 'Uploaded' }).waitFor({ timeout: 50_000 })
    await button('Serial Monitor').and(page.locator('[aria-pressed="true"]')).waitFor()
  }
  await button('Disconnect').click()
  await status('Not connected')
  const before = (await history()).length
  await run()
  await page.waitForTimeout(500)
  await status('Not connected')
  assert.equal((await history()).length, before)
  // A new page starts fresh, as the app does.
  await page.reload()
  await button('Arduino Uno').waitFor()
  await run()
  await status('Connected to')
  await board('hello\n')
  await row('hello').waitFor()
})

test('waits while the board is unplugged, then connects again', { skip }, async () => {
  await emit('remove')
  await writeFile(file('unplugged'), '')
  await status('Waiting for')
  await rm(file('unplugged'))
  await emit('add')
  await status('Connected to')
  await board('back again\n')
  await row('back again').waitFor()
})

test('explains when another app has the port', { skip }, async () => {
  await button('Disconnect').click()
  await status('Not connected')
  await button('Clear log').click()
  await writeFile(file('busy'), '')
  await button('Connect').click()
  await status('Another app is using this port')
  await page.locator('.log', { hasText: 'Another app is using this port' }).waitFor()
  await rm(file('busy'))
  await button('Connect').click()
  await status('Connected to')
})

test('leaves nothing running when the app closes', { skip }, async () => {
  const running = () => {
    try {
      return execFileSync('pgrep', ['-f', `fake-monitor.py ${temp}`], { encoding: 'utf8' }).trim()
    } catch {
      return ''
    }
  }
  assert.notEqual(running(), '')
  await app.close()
  app = null
  for (let i = 0; i < 20 && running(); i++) await new Promise((done) => setTimeout(done, 100))
  assert.equal(running(), '')
})
