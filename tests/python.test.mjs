import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch, sketchMenu } from './launch.mjs'

// Uses the real Pyright. No Raspberry Pi or Python is needed.
const CODE = 'from gpiozero import LED\nfrom helpers import wait_for_it\n\nled = LED(17)\n\n'
let temp, root, app, page

before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'embed-python-'))
  root = join(temp, 'Garden')
  await mkdir(root)
  await writeFile(join(root, 'main.py'), CODE)
  await writeFile(join(root, 'helpers.py'), 'def wait_for_it(seconds: float) -> None:\n    """Waits a while."""\n')
  ;({ app, page } = await launch(temp, root))
})

after(async () => {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {})
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const suggestion = (name) => page.locator(`.suggest-widget .monaco-list-row[aria-label^="${name}"]`).first()
const problem = (text) => page.locator('.problem', { hasText: text })
const status = (text) => page.locator('.status', { hasText: text }).waitFor()
const shot = (name) => process.env.SCREENSHOT_PYTHON && page.screenshot({ path: `${process.env.SCREENSHOT_PYTHON}-${name}.png` })
/** Types on line 5, after emptying it. */
const type = async (text) => {
  await page.keyboard.press('Escape')
  const line = page.locator('.view-line').nth(4)
  await line.click()
  await page.keyboard.press('End')
  if ((await line.innerText()).trim()) {
    await page.keyboard.press('Shift+Home')
    await page.keyboard.press('Backspace')
  }
  await page.keyboard.type(text, { delay: 20 })
}
/** The checker may still be starting, so ask again until it answers. */
const typeUntil = async (text, name) => {
  for (let attempt = 0; ; attempt++) {
    await type(text)
    try {
      return await suggestion(name).waitFor({ timeout: 2000 })
    } catch (error) {
      if (attempt === 6) throw error
    }
  }
}

test('suggests what a gpiozero part can do', async () => {
  await typeUntil('led.', 'blink')
  await shot('suggest')
  await page.keyboard.type('tog')
  await suggestion('toggle').waitFor()
})

test("suggests the project's own functions and Python's", async () => {
  await typeUntil('wait_f', 'wait_for_it')
  await typeUntil('pri', 'print')
})

test('shows what a function expects', async () => {
  await type('led.blink(')
  await page.keyboard.press('ControlOrMeta+Shift+Space')
  await page.locator('.parameter-hints-widget').getByText('on_time').first().waitFor()
})

test('marks mistakes while typing, and not libraries that are only on the Pi', async () => {
  await type('import picamera2; ledd.on()')
  await page.getByRole('button', { name: /^Problems/ }).click()
  await problem('"ledd" is not defined').waitFor()
  assert.equal(await page.locator('.problem').count(), 1)
  await type('if led.is_lit')
  await problem('Expected ":"').waitFor()
  await shot('problems')
  await type('led.on()')
  await page.getByText('No problems.').waitFor()
})

test('Verify checks every file, including closed ones', async () => {
  await writeFile(join(root, 'helpers.py'), 'def wait_for_it(seconds:\n    pass\n')
  await sketchMenu(app, 'Verify')
  await status('Build failed')
  await problem('helpers.py').first().waitFor()
  await writeFile(join(root, 'helpers.py'), 'from anything import *\ndef wait_for_it(seconds):\n    pause(seconds)\n')
  await sketchMenu(app, 'Verify')
  await status('Verified')
  assert.match(await page.locator('.output-body').innerText(), /No mistakes found/)
})

test('creates a Python file', async () => {
  await app.evaluate(({ Menu }) => {
    const build = Menu.buildFromTemplate
    Menu.buildFromTemplate = (items) => {
      Menu.buildFromTemplate = build
      items.find((item) => item.label === 'New File').click()
      return { popup: ({ callback }) => callback() }
    }
  })
  await page.getByRole('button', { name: 'New file or folder' }).click()
  await page.locator('.new-file').fill('sensor.py')
  await page.keyboard.press('Enter')
  await page.locator('.tab[data-active=true]', { hasText: 'sensor.py' }).waitFor()
  assert.equal(await readFile(join(root, 'sensor.py'), 'utf8'), '')
  await page.keyboard.type('import time')
  await page.locator('.view-line .mtk1, .view-line span span').first().waitFor()
})

test('stops the checker when the app closes', { skip: process.platform === 'win32' }, async () => {
  const servers = () => execFileSync('ps', ['ax', '-o', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n').filter((line) => line.includes('langserver.index.js') && !line.includes('ps ax'))
  const own = await app.evaluate(() => process.pid)
  const mine = servers().filter((line) => line.trim().split(/\s+/)[1] === String(own)).map((line) => Number.parseInt(line, 10))
  assert.equal(mine.length, 1)
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
  for (let i = 0; i < 50 && servers().some((line) => Number.parseInt(line, 10) === mine[0]); i++) await new Promise((resolve) => setTimeout(resolve, 100))
  assert.ok(!servers().some((line) => Number.parseInt(line, 10) === mine[0]))
})
