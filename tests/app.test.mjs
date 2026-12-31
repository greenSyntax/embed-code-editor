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
  await writeFile(join(root, 'sensor.h'), '#pragma once\n')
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

test('colors code by meaning', async () => {
  const colorOf = (text) =>
    page.evaluate((wanted) => {
      const span = [...document.querySelectorAll('.view-line span span')].find((s) => s.textContent.replaceAll('\u00a0', ' ').trim() === wanted)
      return span && getComputedStyle(span).color
    }, text)
  await page.waitForFunction(() => document.querySelectorAll('.view-line span span').length > 30)
  assert.equal(await colorOf('void'), 'rgb(243, 147, 231)')
  assert.equal(await colorOf('if'), 'rgb(243, 147, 231)')
  assert.equal(await colorOf('() {'), 'rgb(255, 255, 255)')
  assert.equal(await colorOf('readTemperature'), 'rgb(99, 189, 255)')
  assert.equal(await colorOf('"Too warm"'), 'rgb(117, 213, 99)')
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
  await page.getByLabel('New file', { exact: true }).click()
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
