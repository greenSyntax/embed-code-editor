import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { copyConsole, launch, startBuild } from './launch.mjs'

const GOOD = 'void setup() {\n  pinMode(LED_BUILTIN, OUTPUT);\n}\n\nvoid loop() {\n  delay(500);\n}\n'
let temp, root, app, page

before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'embed-verify-'))
  root = join(temp, 'Blink')
  await mkdir(root)
  await writeFile(join(root, 'Blink.ino'), GOOD)
  await writeFile(join(root, 'util.cpp'), 'int twice(int x) {\n  return x * 2;\n}\n')
  ;({ app, page } = await launch(temp, root))
})

after(async () => {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {})
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const status = (text) => page.locator('.status', { hasText: text }).waitFor({ timeout: 50_000 })
const verify = () => startBuild(app, page, 'Verify')
const replaceAll = async (text) => {
  await page.locator('.monaco-editor').click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.press('Delete')
  await page.keyboard.insertText(text)
  // The editor may add its own closing bracket after typed text. Remove anything after the cursor.
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+ArrowDown' : 'Control+Shift+End')
  await page.keyboard.press('Delete')
}

test('stops a build that is still starting', async () => {
  const result = await page.evaluate(() => {
    const build = window.embed.verify()
    window.embed.stopBuild()
    return build
  })
  assert.equal(result.status, 'stopped')
})

test('has nothing to copy before the first build', async () => {
  // Other tests above may have built already, so start from an empty console.
  await page.reload()
  await page.locator('.view-line').first().waitFor()
  assert.equal(await copyConsole(app, page), null)
  await page.locator('.toast', { hasText: 'There is nothing to copy yet' }).waitFor()
})

test('stops a build', async () => {
  await verify()
  await page.getByRole('button', { name: 'Stop' }).click()
  await status('Stopped')
})

test('compiles a sketch and shows memory use', async () => {
  await verify()
  await status('Verified')
  assert.match(await page.locator('.output-body').innerText(), /Flash [\d,]+ of 32,256 bytes .* RAM \d+ of 2,048 bytes/)
  const copied = await copyConsole(app, page)
  assert.match(copied, /^Flash [\d,]+ of 32,256 bytes/)
  assert.match(copied, /Global variables use/)
})

test('saves, then lists errors that open the right file and line', async () => {
  await writeFile(join(root, 'util.cpp'), 'int twice(int x) {\n  return y * 2;\n}\n')
  await replaceAll('void setup() {\n  pinMod(1, OUTPUT);\n}\nvoid loop() {}\n')
  await verify()
  await status('Build failed')
  assert.match(await readFile(join(root, 'Blink.ino'), 'utf8'), /pinMod\(1, OUTPUT\);/)
  const list = page.locator('.problem')
  // Files compile at the same time, so their errors can come in any order.
  assert.deepEqual((await list.allInnerTexts()).map((text) => text.split("\n").pop()).sort(), ["Blink.ino:2", "util.cpp:2"])
  await page.locator('.squiggly-error').first().waitFor()
  assert.match(await list.filter({ hasText: 'pinMod' }).innerText(), /suggested alternative: 'pinMode'[\s\S]*Blink\.ino:2/)
  if (process.env.SCREENSHOT_VERIFY) await page.screenshot({ path: process.env.SCREENSHOT_VERIFY })
  const copied = await copyConsole(app, page)
  assert.match(copied, /^util\.cpp:2: error: 'y' was not declared/m)
  assert.match(copied, /^Blink\.ino:2: error: 'pinMod' was not declared.*\n  suggested alternative: 'pinMode'/m)
  // Moving the console keeps its contents, and problems still open their file.
  const box = async (selector) => page.locator(selector).first().boundingBox()
  await page.getByRole('button', { name: 'Move console to the right' }).click()
  assert.ok((await box('.output')).x >= (await box('.code')).x + (await box('.code')).width - 1)
  // At the smallest window size, the button stays on the same row as the tabs.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(860, 540))
  await page.waitForFunction(() => window.innerWidth <= 860)
  const run = await page.getByRole('button', { name: 'Run', exact: true }).boundingBox()
  assert.ok(run.x + run.width <= 860, 'the toolbar fits')
  assert.ok(Math.abs((await box('.move')).y - (await box('.output-tabs button')).y) < 4)
  // Also with the Terminal's extra button and the number of problems.
  await page.getByRole('button', { name: 'Terminal', exact: true }).click()
  await page.getByRole('button', { name: 'New terminal' }).waitFor()
  assert.ok(Math.abs((await box('.move')).y - (await box('.output-tabs button')).y) < 4)
  await page.getByRole('button', { name: /^Problems/ }).click()
  if (process.env.SCREENSHOT_RIGHT) await page.screenshot({ path: process.env.SCREENSHOT_RIGHT })
  await page.reload()
  await page.getByRole('button', { name: 'Move console to the bottom' }).click()
  assert.ok((await box('.output')).y >= (await box('.code')).y + (await box('.code')).height - 1)
  await page.waitForFunction(() => !document.querySelector('.toolbar').innerText.includes('Loading'))
  await verify()
  await status('Build failed')
  await page.getByRole('button', { name: 'Move console to the right' }).click()
  await list.filter({ hasText: 'util.cpp' }).click()
  await page.locator('.tab[data-active=true]', { hasText: 'util.cpp' }).waitFor()
  await page.locator('.active-line-number', { hasText: /^2$/ }).waitFor()
  await page.locator('.squiggly-error').first().waitFor()
})

test('explains a missing library', async () => {
  await page.locator('.file', { hasText: 'Blink.ino' }).click()
  await replaceAll('#include <DHT.h>\nvoid setup() {}\nvoid loop() {}\n')
  await verify()
  await status('Build failed')
  await page.locator('.problem', { hasText: "The library that provides DHT.h isn't installed." }).waitFor()
})
