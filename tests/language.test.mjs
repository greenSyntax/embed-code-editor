import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch, startBuild } from './launch.mjs'

// Uses the real language server, clangd and Arduino Uno package.
const CODE = '#include "motor.h"\nint ledPin = 13;\nvoid setup() {\n  pinMode(ledPin, OUTPUT);\n\n}\n\nvoid loop() {\n}\n'
let temp, app, page

before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'embed-language-'))
  const root = join(temp, 'Blink')
  await mkdir(root)
  await writeFile(join(root, 'Blink.ino'), CODE)
  await writeFile(join(root, 'motor.h'), '#pragma once\nint motorSpeed(int level);\n')
  ;({ app, page } = await launch(temp, root))
})

after(async () => {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {})
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

// Matches the row's own label, because the visible text is split up to highlight what was typed.
const suggestion = (name) => page.locator(`.suggest-widget .monaco-list-row[aria-label^="${name}"]`).first()
const servers = () => {
  const list = execFileSync('ps', ['ax', '-o', 'pid=,command='], { encoding: 'utf8' }).split('\n')
  return list.filter((line) => line.includes('arduino-language-server') && line.includes(temp)).map((line) => Number.parseInt(line, 10))
}
/** Empties line 5, inside setup(), and puts the cursor there. */
const emptyLine = async () => {
  await page.keyboard.press('Escape')
  const line = page.locator('.view-line').nth(4)
  await line.click()
  await page.keyboard.press('End')
  if (!(await line.innerText()).trim()) return
  await page.keyboard.press('Shift+Home')
  await page.keyboard.press('Backspace')
}
/** The server may still be reading the board's files, so ask again until it knows them. */
const typeUntil = async (text, name) => {
  for (let attempt = 0; ; attempt++) {
    await emptyLine()
    await page.keyboard.type(text, { delay: 20 })
    try {
      return await suggestion(name).waitFor({ timeout: 2000 })
    } catch (error) {
      if (attempt === 6) throw error
    }
  }
}

test('suggests what a board object can do', async () => {
  await typeUntil('Serial.', 'available')
  if (process.env.SCREENSHOT_SUGGEST) await page.screenshot({ path: process.env.SCREENSHOT_SUGGEST })
  await page.keyboard.type('printl')
  await suggestion('println').waitFor()
})

test('completes an Arduino function and shows what it expects', async () => {
  await typeUntil('digitalW', 'digitalWrite')
  await page.keyboard.press('Enter')
  const hint = page.locator('.parameter-hints-widget')
  await page.keyboard.press('ControlOrMeta+Shift+Space')
  await hint.getByText('uint8_t val').first().waitFor()
  if (process.env.SCREENSHOT_HINT) await page.screenshot({ path: process.env.SCREENSHOT_HINT })
  assert.match(await page.locator('.view-line').nth(4).innerText(), /digitalWrite\(/)
  // Accepting a suggestion must not add #include lines.
  assert.match(await page.locator('.view-line').first().innerText(), /motor\.h/)
})

test("knows the sketch's other files", async () => {
  await typeUntil('motorS', 'motorSpeed')
})

test('explains a function on hover', async () => {
  await emptyLine()
  await page.locator('.view-line span', { hasText: /^pinMode$/ }).last().hover()
  await page.locator('.monaco-hover').getByText('uint8_t mode').first().waitFor()
  if (process.env.SCREENSHOT_HOVER) await page.screenshot({ path: process.env.SCREENSHOT_HOVER })
  await page.mouse.move(0, 0)
})

/** What the server suggests at the end of line 5, without typing anything. */
const answers = async () => {
  const text = (await page.locator('.view-line').nth(4).innerText()).trimEnd()
  const answer = await page.evaluate((at) => window.embed.askLanguage('completion', 'Blink.ino', 4, at), text.length)
  return answer?.items?.map((item) => item.filterText) ?? []
}
const knows = async (name) => {
  let last
  for (let attempt = 0; attempt < 24; attempt++) {
    last = await answers()
    if (last.length && last.every((item) => item.toLowerCase().includes(name.toLowerCase()))) return
    await page.waitForTimeout(250)
  }
  assert.fail(`Expected only ${name}, got ${last}`)
}

test('comes back after the language server stops unexpectedly', async () => {
  await typeUntil('analogRea', 'analogRead')
  const [server] = servers()
  assert.ok(server)
  process.kill(server, 'SIGKILL')
  // The unsaved text must reach the new server too.
  await page.waitForTimeout(300)
  await knows('analogRead')
  assert.ok(!servers().includes(server))
})

test('says why suggestions are off when the board package is missing', async () => {
  await typeUntil('delayMicro', 'delayMicroseconds')
  await page.evaluate(() => window.embed.chooseBoard({ name: 'ESP32 Dev Module', fqbn: 'esp32:esp32:esp32' }))
  const off = page.getByLabel('File details').getByText('Suggestions off')
  await off.waitFor()
  assert.match(await off.getAttribute('title'), /ESP32 Dev Module is installed/)
  await page.evaluate(() => window.embed.chooseBoard({ name: 'Arduino Uno', fqbn: 'arduino:avr:uno' }))
  await off.waitFor({ state: 'hidden' })
  await knows('delayMicroseconds')
})

test('shows a missing semicolon while typing, on the right line', async () => {
  await page.getByRole('button', { name: 'Problems' }).click()
  await emptyLine()
  // motor.h isn't used, but that is a style tip and not a problem.
  await page.getByText('No problems.').waitFor()
  await page.keyboard.type('delay(1000) // wait')
  const problem = page.locator('.problem')
  await problem.waitFor()
  // The next word is on line 6, but line 5 needs the semicolon.
  assert.match(await problem.innerText(), /^Expected ';' after expression\s+Blink\.ino:5$/)
  const [mark, line] = await Promise.all([page.locator('.squiggly-error').first().boundingBox(), page.locator('.view-line').nth(4).boundingBox()])
  assert.ok(Math.abs(mark.y - line.y) < 6 && mark.width > 60, JSON.stringify([mark, line]))
  if (process.env.SCREENSHOT_LIVE) await page.screenshot({ path: process.env.SCREENSHOT_LIVE })
  for (let i = 0; i < ' // wait'.length; i++) await page.keyboard.press('ArrowLeft')
  await page.keyboard.type(';')
  await page.getByText('No problems.').waitFor()
  await page.locator('.squiggly-error').first().waitFor({ state: 'detached' })
})

test("the compiler's errors give way to live ones after an edit", async () => {
  await emptyLine()
  await page.keyboard.type('delay(1000)')
  await startBuild(app, page, 'Verify')
  await page.locator('.status', { hasText: 'Build failed' }).waitFor({ timeout: 50_000 })
  const problem = page.locator('.problem')
  assert.equal(await problem.count(), 1)
  assert.match(await problem.innerText(), /^expected ';' before[\s\S]*Blink\.ino:5$/)
  await page.locator('.view-line').nth(4).click()
  await page.keyboard.press('End')
  await page.keyboard.type(';')
  await page.getByText('See Output for details').waitFor()
  await page.locator('.squiggly-error').first().waitFor({ state: 'detached' })
})

test('leaves nothing running when the app quits', async () => {
  // Earlier runs have cleaned up after themselves.
  assert.equal((await readdir(join(temp, 'test profile', 'language'))).length, 1)
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
  app = null
  for (let attempt = 0; attempt < 20 && servers().length; attempt++) await new Promise((done) => setTimeout(done, 100))
  assert.deepEqual(servers(), [])
})
