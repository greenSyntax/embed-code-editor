import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch } from './launch.mjs'

const CODE = `#include <DHT.h>
// Reads the room temperature.
DHT dht(4, DHT22);
const uint8_t LED = LED_BUILTIN;

void setup() {
  Serial.begin(115200);
  pinMode(LED, OUTPUT);
}

void loop() {
  float t = dht.readTemperature();
  if (t >= 30.5 && t != 0) {
    Serial.println("Too warm");
  }
  delay(2000);
}
`
let temp, root, app, page

before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'embed-test-'))
  root = join(temp, 'Weather')
  await mkdir(root)
  await writeFile(join(root, 'Weather.ino'), CODE)
  await writeFile(join(root, 'sensor.h'), '#pragma once\r\n')
  await mkdir(join(root, '.git'))
  await writeFile(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  await writeFile(join(temp, 'secret.txt'), 'private')
  await symlink(join(temp, 'secret.txt'), join(root, 'link.txt'))
  ;({ app, page } = await launch(temp, root))
})

after(async () => {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {})
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const menu = (command) =>
  app.evaluate(({ BrowserWindow }, name) => BrowserWindow.getAllWindows()[0].webContents.send('menu', name), command)

test('uses the bundled fonts', async () => {
  await page.evaluate(() => document.fonts.ready)
  const loaded = await page.evaluate(() => [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/["']/g, '')))
  assert.ok(loaded.includes('Open Sans') && loaded.includes('Fira Code'), loaded.join())
  assert.match(await page.locator('.view-lines').evaluate((e) => getComputedStyle(e).fontFamily), /Fira Code/)
  assert.match(await page.locator('.sidebar').evaluate((e) => getComputedStyle(e).fontFamily), /Open Sans/)
})

const bracketsAreWhite = async () => {
  await page.waitForFunction(() => document.querySelectorAll('.view-line span span').length > 30)
  const colors = await page.evaluate(() =>
    [...document.querySelectorAll('.view-line span span')]
      .filter((span) => /^[\s(){};]+$/.test(span.textContent) && span.textContent.trim())
      .map((span) => getComputedStyle(span).color)
  )
  assert.ok(colors.length > 5)
  assert.deepEqual([...new Set(colors)], ['rgb(255, 255, 255)'])
}

test('colors code by meaning', async () => {
  // Colors arrive a moment after the text, so wait for each one.
  const hasColor = (text, color) =>
    page.waitForFunction(([wanted, expected]) => {
      const span = [...document.querySelectorAll('.view-line span span')].find((s) => s.textContent.replaceAll('\u00a0', ' ').trim() === wanted)
      return span && getComputedStyle(span).color === expected
    }, [text, color]).catch(() => assert.fail(`${text} is not ${color}`))
  await hasColor('void', 'rgb(243, 147, 231)')
  await hasColor('if', 'rgb(243, 147, 231)')
  await hasColor('readTemperature', 'rgb(99, 189, 255)')
  await hasColor('"Too warm"', 'rgb(117, 213, 99)')
  await bracketsAreWhite()
})

test('shows file details and the Git branch', async () => {
  const bar = page.getByLabel('File details')
  const shows = (text) => bar.getByText(text, { exact: true }).waitFor()
  for (const text of ['LF', 'Line 1:1', 'UTF8', '2 spaces', 'main']) await shows(text)
  await page.locator('.view-line').nth(6).click()
  await page.keyboard.press('End')
  await shows('Line 7:24')
  if (process.env.SCREENSHOT_BAR) await page.screenshot({ path: process.env.SCREENSHOT_BAR })
  await writeFile(join(root, '.git', 'HEAD'), 'ref: refs/heads/feature/sensor\n')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await shows('feature/sensor')
  await page.locator('.file', { hasText: 'sensor.h' }).click()
  await shows('CRLF')
  await page.locator('.tab', { hasText: 'sensor.h' }).getByRole('button').last().click()
})

/** Waits for a size, because the page can still be handling the last mouse move. */
const near = async (measure, wanted) => {
  let actual
  for (let i = 0; i < 30; i++) {
    actual = await measure()
    if (Math.abs(actual - wanted) <= 3) return
    await page.waitForTimeout(100)
  }
  assert.fail(`${actual} is not near ${wanted}`)
}

test('resizes the console by dragging its edge, in both positions', async () => {
  const handle = page.getByRole('separator', { name: 'Resize console' })
  const size = async () => page.locator('.output').boundingBox()
  const drag = async (dx, dy) => {
    const box = await handle.boundingBox()
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx / 2, y + dy / 2)
    await page.mouse.move(x + dx, y + dy)
    if (process.env.SCREENSHOT_DRAG && dx === -100) await page.screenshot({ path: process.env.SCREENSHOT_DRAG })
    await page.mouse.up()
  }
  const usualHeight = (await size()).height
  await drag(0, -80)
  await near(async () => (await size()).height, usualHeight + 80)

  await page.getByRole('button', { name: 'Move console to the right' }).click()
  const usualWidth = (await size()).width
  await drag(-100, 0)
  await near(async () => (await size()).width, usualWidth + 100)
  await page.reload()
  await page.locator('.view-line').first().waitFor()
  await near(async () => (await size()).width, usualWidth + 100)

  // Neither side can be squeezed away.
  await drag(-2000, 0)
  await near(async () => (await page.locator('.code').boundingBox()).width, 240)
  await drag(2000, 0)
  await near(async () => (await size()).width, 320)
  await handle.press('ArrowLeft')
  await near(async () => (await size()).width, 344)
  await handle.dblclick()
  await near(async () => (await size()).width, usualWidth)

  // Each position keeps its own size.
  await page.getByRole('button', { name: 'Move console to the bottom' }).click()
  await near(async () => (await size()).height, usualHeight + 80)
  await handle.dblclick()
  await near(async () => (await size()).height, usualHeight)
})

test('resizes the left pane by dragging its edge, and Visualization on its own', async () => {
  const handle = page.getByRole('separator', { name: 'Resize left pane' })
  const width = async (selector = '.sidebar') => (await page.locator(selector).boundingBox()).width
  const open = (name) => page.getByRole('button', { name, exact: true }).click()
  const drag = async (dx) => {
    const box = await handle.boundingBox()
    const [x, y] = [box.x + box.width / 2, box.y + 100]
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx / 2, y)
    await page.mouse.move(x + dx, y)
    if (process.env.SCREENSHOT_PANE && dx === 120) await page.screenshot({ path: process.env.SCREENSHOT_PANE })
    await page.mouse.up()
  }
  await open('Sketch')
  await near(async () => await width(), 232)
  await drag(60)
  await near(async () => await width(), 292)
  await open('Visualization')
  await near(async () => await width(), 372)
  await drag(120)
  await near(async () => await width(), 492)
  await page.reload()
  await page.locator('.view-line').first().waitFor()
  await near(async () => await width(), 292)
  await open('Visualization')
  await near(async () => await width(), 492)

  // Neither side can be squeezed away.
  await drag(3000)
  await near(async () => await width('main'), 420)
  await page.getByRole('button', { name: 'Move console to the right' }).click()
  await drag(3000)
  await near(async () => await width('main'), 560)
  await page.getByRole('button', { name: 'Move console to the bottom' }).click()
  await drag(-3000)
  await near(async () => await width(), 320)
  await handle.press('ArrowRight')
  await near(async () => await width(), 344)
  await handle.dblclick()
  await near(async () => await width(), 372)
  await open('Sketch')
  await handle.dblclick()
  await near(async () => await width(), 232)
})

test('uses the space of the window buttons in full screen', { skip: process.platform !== 'darwin' }, async () => {
  const left = async () => (await page.locator('.toolbar .pill').first().boundingBox()).x
  // Pretends to be in full screen, so the test doesn't take over the screen.
  const mode = async (full) => {
    await app.evaluate(({ BrowserWindow }, value) => {
      const window = BrowserWindow.getAllWindows()[0]
      window.isFullScreen = () => value
      window.emit('resize')
    }, full)
    await page.waitForFunction((value) => document.documentElement.dataset.fullscreen === String(value), full)
  }
  await menu('toggle-pane')
  await page.getByRole('button', { name: 'Show list' }).waitFor()
  assert.equal(await left(), 92)
  await mode(true)
  assert.equal(await left(), 16)
  await mode(false)
  assert.equal(await left(), 92)
  await menu('toggle-pane')
  await page.getByRole('button', { name: 'Hide list' }).waitFor()
})

test('searches from the left pane, and from panels without a search box', async () => {
  assert.equal(await page.locator('.glass-top').innerText(), 'Embed')
  assert.ok(await page.locator('.glass-top img').evaluate((image) => image.naturalWidth > 0))
  const box = page.locator('.sidebar .search input')
  await page.getByRole('button', { name: 'Devices', exact: true }).click()
  assert.equal(await box.isVisible(), false)
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await page.waitForFunction(() => document.activeElement?.closest('.search'))
  await page.getByRole('button', { name: 'Devices', exact: true }).click()
  await menu('search')
  await page.waitForFunction(() => document.activeElement?.closest('.search'))
  await page.keyboard.type('sensor')
  await page.locator('.file', { hasText: 'Weather.ino' }).waitFor({ state: 'detached' })
  assert.equal(await page.locator('.file:visible').count(), 1)
  await page.keyboard.press('Escape')
  await page.locator('.file', { hasText: 'Weather.ino' }).waitFor()
})

test('hides the list, remembers it, and brings it back when needed', async () => {
  const pane = page.locator('.sidebar')
  const width = async () => (await page.locator('.code').boundingBox()).width
  const before = await width()
  const devices = page.getByRole('button', { name: 'Devices', exact: true })
  const place = await devices.boundingBox()
  await page.getByRole('button', { name: 'Hide list' }).click()
  await pane.waitFor({ state: 'hidden' })
  assert.ok((await width()) > before + 150)
  const toggle = await page.locator('.rail').getByRole('button', { name: 'Show list' }).boundingBox()
  assert.deepEqual(await devices.boundingBox(), place)
  assert.equal(toggle.x, place.x)
  assert.ok(await page.getByRole('button', { name: 'Boards', exact: true }).isVisible())
  if (process.env.SCREENSHOT_HIDDEN) await page.screenshot({ path: process.env.SCREENSHOT_HIDDEN })
  await page.reload()
  await page.getByRole('button', { name: 'Show list' }).waitFor()
  assert.equal(await pane.isVisible(), false)
  await page.getByRole('button', { name: 'Libraries', exact: true }).click()
  await pane.waitFor()
  await menu('toggle-pane')
  await page.getByRole('button', { name: 'Show list' }).click()
  await pane.waitFor()
  await menu('toggle-pane')
  await pane.waitFor({ state: 'hidden' })
  await menu('search')
  await page.waitForFunction(() => document.activeElement?.closest('.search'))
  await page.getByRole('button', { name: 'Sketch', exact: true }).click()
  await bracketsAreWhite()
})

test('edits and saves a file', async () => {
  if (process.env.SCREENSHOT) await page.screenshot({ path: process.env.SCREENSHOT })
  await page.locator('.file', { hasText: 'sensor.h' }).click()
  await page.locator('.tab[data-active=true]', { hasText: 'sensor.h' }).waitFor()
  await page.keyboard.type('int pin;')
  await page.locator('.dot').waitFor()
  await menu('save')
  await page.locator('.dot').waitFor({ state: 'detached' })
  assert.match(await readFile(join(root, 'sensor.h'), 'utf8'), /int pin;/)
})

test('creates a file and refuses a bad name', async () => {
  // Stands in for a person using the native menu.
  await app.evaluate(({ Menu }) => {
    const popup = Menu.prototype.popup
    Menu.prototype.popup = function () {
      Menu.prototype.popup = popup
      this.items.find((item) => item.label === 'New File').click()
    }
  })
  await page.getByLabel('New file or folder', { exact: true }).click()
  await page.getByLabel('New file name').fill('../bad.h')
  await page.keyboard.press('Enter')
  await page.locator('.error', { hasText: 'Use a name like' }).waitFor()
  await page.getByLabel('New file name').fill('relay.cpp')
  await page.getByLabel('New file name').press('Enter')
  await page.locator('.tab[data-active=true]', { hasText: 'relay.cpp' }).waitFor()
})

test('cannot reach files outside the sketch', async () => {
  for (const path of ['../secret.txt', 'link.txt']) {
    const result = await page.evaluate((p) => window.embed.readFile(p).catch((e) => e.message), path)
    assert.match(result, /outside the open sketch/)
  }
})

test('asks before closing with unsaved changes', async () => {
  await app.evaluate(({ dialog }) => {
    globalThis.asked = 0
    dialog.showMessageBox = async () => (globalThis.asked++, { response: 1 })
  })
  await page.keyboard.type('x')
  await page.locator('.dot').waitFor()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  await page.waitForTimeout(300)
  assert.equal(await app.evaluate(() => globalThis.asked), 1)
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1)
})
