import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { copyConsole, launch } from './launch.mjs'

let temp, root, app, page

before(async () => {
  temp = await realpath(await mkdtemp(join(tmpdir(), 'embed-terminal-')))
  root = join(temp, 'Blink')
  await mkdir(root)
  await writeFile(join(root, 'Blink.ino'), 'void setup() {}\nvoid loop() {}\n')
  // A plain shell with its own home, so the person's own setup doesn't run.
  ;({ app, page } = await launch(temp, root, { SHELL: '/bin/sh', HOME: temp, PS1: '$ ', npm_test_secret: 'hidden' }))
})

after(async () => {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {})
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const tab = (name) => page.getByRole('button', { name, exact: true })
const screen = () => page.locator('.xterm-rows').innerText()
const until = async (check) => {
  for (let i = 0; i < 80; i++) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.fail(`never true: ${check}`)
}
const shows = (text) => until(async () => (await screen()).replaceAll('\u00a0', ' ').includes(text))
const type = async (text) => {
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
}
const file = (name) => readFile(join(root, name), 'utf8').catch(() => '')
const alive = (id) => { try { process.kill(id, 0); return true } catch { return false } }

test("runs commands in the sketch's folder", async () => {
  await tab('Terminal').click()
  await type('echo "sum $((40 + 2))"; pwd > where.txt; env > env.txt')
  await shows('sum 42')
  assert.equal((await file('where.txt')).trim(), root)
  assert.doesNotMatch(await file('env.txt'), /npm_test_secret|ELECTRON_|EMBED_/)
  if (process.env.SCREENSHOT_TERMINAL) await page.screenshot({ path: process.env.SCREENSHOT_TERMINAL })
})

test('keeps running behind other tabs, and copies all its text', async () => {
  await type('sleep 1; echo "later $((1 + 1))"')
  await tab('Output').click()
  await page.waitForTimeout(1500)
  await tab('Terminal').click()
  await shows('later 2')
  const copied = await copyConsole(app, page)
  assert.match(copied, /sum 42[\s\S]*later 2/)
})

test('fits its size, and shows its text again after a reload', async () => {
  await page.locator('.shell').click()
  await type('stty size > before.txt')
  await until(() => file('before.txt'))
  await page.getByRole('button', { name: 'Move console to the right' }).click()
  await page.waitForTimeout(300)
  const boxes = await page.locator('.output-tabs button').evaluateAll((all) => all.map((item) => item.getBoundingClientRect().top))
  assert.equal(new Set(boxes.map(Math.round)).size, 1, 'the tabs and buttons are on one row')
  if (process.env.SCREENSHOT_TERMINAL) await page.screenshot({ path: process.env.SCREENSHOT_TERMINAL.replace('.png', '-right.png') })
  await page.locator('.shell').click()
  await type('stty size > after.txt')
  await until(() => file('after.txt'))
  const [[rows, cols], [newRows, newCols]] = [await file('before.txt'), await file('after.txt')].map((text) => text.split(' ').map(Number))
  assert.ok(newRows > rows && newCols < cols, `${rows}x${cols} became ${newRows}x${newCols}`)
  await page.getByRole('button', { name: 'Move console to the bottom' }).click()
  await page.locator('.shell').click()
  await type('clear; echo "kept $((3 + 4))"')
  await shows('kept 7')
  await page.reload()
  await page.locator('.view-line').first().waitFor()
  await tab('Terminal').click()
  await shows('kept 7')
})

test('starts again after it ends, and with the button', async () => {
  await type('exit')
  await shows('Press Enter to start a new one')
  await page.keyboard.press('Enter')
  await until(async () => !(await screen()).includes('Press Enter'))
  await type('echo $$ > shell.txt; sleep 300 & echo $! > child.txt')
  await until(() => file('child.txt'))
  const ids = [Number(await file('shell.txt')), Number(await file('child.txt'))]
  assert.ok(ids.every(alive))
  await tab('New terminal').click()
  await until(() => !ids.some(alive))
  await type('echo "new $((5 + 5))"')
  await shows('new 10')
})

test('stops everything when the app closes', async () => {
  await type('echo $$ > shell.txt; sleep 300 & echo $! > child2.txt')
  await until(() => file('child2.txt'))
  const ids = [Number(await file('shell.txt')), Number(await file('child2.txt'))]
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
  await until(() => !ids.some(alive))
})
