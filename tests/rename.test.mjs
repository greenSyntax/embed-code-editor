import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch } from './launch.mjs'

let temp, app, page

before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'embed-rename-'))
  await mkdir(join(temp, 'Blink'))
  await writeFile(join(temp, 'Blink', 'Blink.ino'), 'void setup() {\n  pinMode(13, OUTPUT);\n}\n\nvoid loop() {\n}\n')
  await writeFile(join(temp, 'Blink', 'util.h'), '#pragma once\n')
  await mkdir(join(temp, 'Taken'))
  ;({ app, page } = await launch(temp, join(temp, 'Blink')))
})

after(async () => {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {})
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const title = (name) => page.locator('.title h1', { hasText: new RegExp(`^${name}$`) }).waitFor()
const box = () => page.getByLabel('Sketch name', { exact: true })
const rename = async (name) => {
  if (!(await box().count())) await page.getByRole('button', { name: 'Rename sketch' }).click()
  await box().fill(name)
  await box().press('Enter')
}
const folders = async () => (await readdir(temp)).filter((name) => name !== 'test profile').sort()

test('starts with the current name, and Escape keeps it', async () => {
  await title('Blink')
  if (process.env.SCREENSHOT_TITLE) await page.screenshot({ path: process.env.SCREENSHOT_TITLE })
  await page.getByRole('button', { name: 'Rename sketch' }).click()
  assert.equal(await box().inputValue(), 'Blink')
  if (process.env.SCREENSHOT_RENAME) await page.screenshot({ path: process.env.SCREENSHOT_RENAME })
  await box().fill('Other')
  await box().press('Escape')
  await title('Blink')
  assert.deepEqual(await folders(), ['Blink', 'Taken'])
})

test('refuses bad names and names in use, and changes nothing', async () => {
  await rename('../Away')
  await page.locator('.toast', { hasText: 'Sketch names can use letters' }).waitFor()
  await rename('Taken')
  await page.locator('.toast', { hasText: '"Taken" already exists' }).waitFor()
  assert.deepEqual(await folders(), ['Blink', 'Taken'])
  assert.deepEqual((await readdir(join(temp, 'Blink'))).sort(), ['Blink.ino', 'util.h'])
  await box().press('Escape')
})

test('renames the folder and main file, and keeps unsaved text', async () => {
  await page.locator('.view-line').first().click()
  await page.keyboard.press('Home')
  await page.keyboard.type('int unsaved; ')
  await page.locator('.dot').waitFor()
  await rename('Thermostat')
  await title('Thermostat')
  assert.deepEqual(await folders(), ['Taken', 'Thermostat'])
  assert.deepEqual((await readdir(join(temp, 'Thermostat'))).sort(), ['Thermostat.ino', 'util.h'])
  await page.locator('.tab[data-active=true]', { hasText: 'Thermostat.ino' }).waitFor()
  await page.locator('.dot').waitFor()
  assert.match(await page.locator('.view-line').first().innerText(), /int.unsaved;/)
  assert.doesNotMatch(await readFile(join(temp, 'Thermostat', 'Thermostat.ino'), 'utf8'), /unsaved/)
})

test('code suggestions follow the new name', async () => {
  let answer = ''
  for (let i = 0; i < 40 && !answer.includes('pinMode'); i++) {
    answer = JSON.stringify(await page.evaluate(() => window.embed.askLanguage('hover', 'Thermostat.ino', 1, 5))) ?? ''
    await page.waitForTimeout(250)
  }
  assert.match(answer, /pinMode/)
  const unsaved = JSON.stringify(await page.evaluate(() => window.embed.askLanguage('hover', 'Thermostat.ino', 0, 6)))
  assert.match(unsaved, /unsaved/)
})

test('saves and compiles under the new name', async () => {
  await page.getByRole('button', { name: 'Verify' }).click()
  await page.locator('.status', { hasText: 'Verified' }).waitFor({ timeout: 50_000 })
  assert.match(await readFile(join(temp, 'Thermostat', 'Thermostat.ino'), 'utf8'), /unsaved/)
  assert.deepEqual((await readdir(join(temp, 'Thermostat'))).sort(), ['Thermostat.ino', 'util.h'])
})

test('can change only upper and lower case', async () => {
  await rename('thermostat')
  await title('thermostat')
  assert.deepEqual(await folders(), ['Taken', 'thermostat'])
  assert.deepEqual((await readdir(join(temp, 'thermostat'))).sort(), ['thermostat.ino', 'util.h'])
})
