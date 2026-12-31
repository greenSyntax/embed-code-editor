import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch } from './launch.mjs'

let temp, root, trash, app, page

before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'embed-files-'))
  root = join(temp, 'Blink')
  trash = join(temp, 'trash')
  await mkdir(join(root, 'src'), { recursive: true })
  await mkdir(trash)
  await writeFile(join(root, 'Blink.ino'), 'void setup() {}\nvoid loop() {}\n')
  await writeFile(join(root, 'motor.h'), '#pragma once\n')
  await writeFile(join(root, 'notes.txt'), 'int plain;\n')
  await writeFile(join(root, 'src', 'relay.cpp'), 'int relay;\n')
  await writeFile(join(temp, 'secret.txt'), 'private')
  await symlink(join(temp, 'secret.txt'), join(root, 'link.txt'))
  ;({ app, page } = await launch(temp, root))
  // Stands in for the real Trash, and for a person using the native menu.
  await app.evaluate(({ shell, Menu }, folder) => {
    const { renameSync } = process.getBuiltinModule('fs')
    const { basename, join } = process.getBuiltinModule('path')
    shell.trashItem = async (path) => renameSync(path, join(folder, basename(path)))
    Menu.prototype.popup = function ({ callback }) {
      globalThis.shown = this.items.filter((item) => item.type !== 'separator').map(({ label, enabled }) => ({ label, enabled }))
      // The menu closes before the click is reported, as on a Mac.
      callback()
      this.items.find((item) => item.label === globalThis.choice)?.click()
    }
  }, trash)
})

after(async () => {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {})
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const file = (name) => page.locator(`.file[title="${name}"]`)
const choose = async (name, choice) => {
  await app.evaluate((_, label) => { globalThis.choice = label }, choice)
  await file(name).click({ button: 'right' })
}
const box = () => page.getByLabel('File name', { exact: true })
const rename = async (name, next) => {
  await choose(name, 'Rename')
  await box().fill(next)
  await box().press('Enter')
}
const toast = (text) => page.locator('.toast', { hasText: text }).waitFor()
const names = async () => (await readdir(root)).sort()

test('offers Rename and Delete, but never deletes the main file', async () => {
  await choose('motor.h', null)
  await page.waitForTimeout(500)
  assert.deepEqual(await app.evaluate(() => globalThis.shown), [{ label: 'Rename', enabled: true }, { label: 'Delete', enabled: true }])
  await choose('Blink.ino', null)
  await page.waitForTimeout(500)
  assert.deepEqual(await app.evaluate(() => globalThis.shown), [{ label: 'Rename', enabled: true }, { label: 'Delete', enabled: false }])
  await assert.rejects(page.evaluate(() => window.embed.deleteFile('Blink.ino')), /needs this file/)
  await assert.rejects(page.evaluate(() => window.embed.renameFile('Blink.ino', 'Other.ino')), /needs this file/)
  assert.deepEqual(await names(), ['Blink.ino', 'link.txt', 'motor.h', 'notes.txt', 'src'])
})

test('refuses files outside the sketch and bad names', async () => {
  for (const path of ['../secret.txt', 'link.txt', 'missing.h']) {
    await assert.rejects(page.evaluate((p) => window.embed.deleteFile(p), path), /no longer in the sketch/)
    await assert.rejects(page.evaluate((p) => window.embed.renameFile(p, 'a.h'), path), /no longer in the sketch/)
  }
  await rename('motor.h', '../motor.h')
  await toast('Use a name like')
  await box().fill('notes.txt')
  await box().press('Enter')
  await toast('"notes.txt" already exists')
  await box().press('Escape')
  await file('motor.h').waitFor()
  assert.equal(await readFile(join(temp, 'secret.txt'), 'utf8'), 'private')
  assert.equal(await readFile(join(root, 'notes.txt'), 'utf8'), 'int plain;\n')
})

test('renames an open file and keeps its unsaved text', async () => {
  await file('motor.h').click()
  await page.locator('.tab[data-active=true]', { hasText: 'motor.h' }).waitFor()
  await page.keyboard.type('// draft')
  await page.locator('.dot').waitFor()
  await choose('motor.h', 'Rename')
  if (process.env.SCREENSHOT_FILE) await page.screenshot({ path: process.env.SCREENSHOT_FILE })
  assert.equal(await box().evaluate((input) => input.value.slice(input.selectionStart, input.selectionEnd)), 'motor')
  await box().fill('engine.h')
  await box().press('Enter')
  await page.locator('.tab[data-active=true]', { hasText: 'engine.h' }).waitFor()
  await page.locator('.dot').waitFor()
  assert.match(await page.locator('.view-lines').innerText(), /draft/)
  assert.deepEqual(await names(), ['Blink.ino', 'engine.h', 'link.txt', 'notes.txt', 'src'])
})

test('renames files in folders, and from text to code', async () => {
  await rename('src/relay.cpp', 'switch.cpp')
  await file('src/switch.cpp').waitFor()
  assert.deepEqual(await readdir(join(root, 'src')), ['switch.cpp'])
  await file('notes.txt').click()
  await page.locator('.tab[data-active=true]', { hasText: 'notes.txt' }).waitFor()
  await rename('notes.txt', 'notes.h')
  await page.locator('.tab[data-active=true]', { hasText: 'notes.h' }).waitFor()
  await page.locator('.view-line .mtk1, .view-line span', { hasText: /^int$/ }).first().waitFor()
})

test('moves a file to the Trash with its latest text', async () => {
  await file('engine.h').click()
  await page.locator('.tab[data-active=true]', { hasText: 'engine.h' }).waitFor()
  await choose('engine.h', 'Delete')
  await toast('Moved engine.h to the Trash')
  await file('engine.h').waitFor({ state: 'detached' })
  assert.equal(await page.locator('.tab', { hasText: 'engine.h' }).count(), 0)
  assert.match(await readFile(join(trash, 'engine.h'), 'utf8'), /draft/)
  assert.deepEqual(await names(), ['Blink.ino', 'link.txt', 'notes.h', 'src'])
})

const add = async (button, choice, name) => {
  await app.evaluate((_, label) => { globalThis.choice = label }, choice)
  await page.getByRole('button', { name: button, exact: true }).click()
  const input = page.getByLabel(choice === 'New Folder' ? 'New folder name' : 'New file name')
  await input.fill(name)
  await input.press('Enter')
}
const tab = (name) => page.locator('.tab[data-active=true]', { hasText: name }).waitFor()

test('adds files of any type, Markdown files and folders', async () => {
  await add('New file or folder', 'New File', 'settings.yaml')
  await tab('settings.yaml')
  assert.deepEqual(await app.evaluate(() => globalThis.shown.map((item) => item.label)), ['New File', 'New Markdown File', 'New Folder'])
  await add('New file or folder', 'New Markdown File', 'wiring')
  await tab('wiring.md')
  await add('New file or folder', 'New Folder', 'docs')
  await file('docs').waitFor()
  await add('Add to docs', 'New Folder', 'parts')
  await file('docs/parts').waitFor()
  await add('Add to docs/parts', 'New Markdown File', 'list.md')
  await tab('docs/parts/list.md')
  await page.keyboard.type('# Parts')
  if (process.env.SCREENSHOT_NEW) {
    await page.getByRole('button', { name: 'Add to docs', exact: true }).hover()
    await page.screenshot({ path: process.env.SCREENSHOT_NEW })
  }
  assert.deepEqual(await names(), ['Blink.ino', 'docs', 'link.txt', 'notes.h', 'settings.yaml', 'src', 'wiring.md'])
  await file('docs').click()
  await file('docs/parts').waitFor({ state: 'detached' })
  await file('docs').click()
  await file('docs/parts/list.md').waitFor()
})

test('refuses bad names, existing names and places outside the sketch', async () => {
  const fails = (method, args, message) => assert.rejects(page.evaluate(([m, a]) => window.embed[m](...a), [method, args]), message)
  await fails('createFile', ['', 'notes.h'], /already exists/)
  await fails('createFile', ['', 'sensor'], /Use a name like/)
  await fails('createFile', ['', 'src/a.h'], /Use a name like/)
  await fails('createFile', ['..', 'a.h'], /no longer in the sketch/)
  await fails('createFolder', ['', '../out'], /Use a folder name/)
  await fails('createFolder', ['', 'src'], /already exists/)
  await fails('createFolder', ['', 'build'], /build tools/)
  await fails('createFolder', ['..', 'out'], /no longer in the sketch/)
  await fails('renameFolder', ['..', 'out'], /no longer in the sketch/)
  await fails('renameFolder', ['', 'out'], /Rename the sketch/)
  await fails('deleteFolder', ['..'], /no longer in the sketch/)
  await fails('deleteFolder', [''], /needs this folder/)
  assert.deepEqual((await readdir(temp)).filter((name) => /^(out|a\.h)$/.test(name)), [])
})

test('says so when a file is not text', async () => {
  await writeFile(join(root, 'docs', 'photo.png'), Buffer.from([137, 80, 78, 71, 0, 0, 1]))
  await add('Add to docs', 'New File', 'pins.csv')
  await tab('docs/pins.csv')
  await file('docs/photo.png').click()
  await toast("isn't a text file")
  assert.equal(await page.locator('.tab', { hasText: 'photo.png' }).count(), 0)
})

test('renames and deletes a folder with an unsaved file open', async () => {
  await file('docs/parts/list.md').click()
  await tab('docs/parts/list.md')
  await page.keyboard.type('!')
  await choose('docs', 'Rename')
  await page.getByLabel('Folder name', { exact: true }).fill('guide')
  await page.getByLabel('Folder name', { exact: true }).press('Enter')
  await tab('guide/parts/list.md')
  assert.match(await page.locator('.view-lines').innerText(), /Parts/)
  await choose('guide', 'Delete')
  await toast('Moved guide to the Trash')
  await file('guide').waitFor({ state: 'detached' })
  assert.equal(await page.locator('.tab', { hasText: 'guide/' }).count(), 0)
  const kept = await readFile(join(trash, 'guide', 'parts', 'list.md'), 'utf8')
  assert.match(kept, /Parts/)
  assert.match(kept, /!/)
  assert.deepEqual(await names(), ['Blink.ino', 'link.txt', 'notes.h', 'settings.yaml', 'src', 'wiring.md'])
})

test('renaming the main file renames the sketch', async () => {
  await rename('Blink.ino', 'Fan.ino')
  await toast('Renamed to Fan')
  await file('Fan.ino').waitFor()
  assert.deepEqual((await readdir(join(temp, 'Fan'))).sort(), ['Fan.ino', 'link.txt', 'notes.h', 'settings.yaml', 'src', 'wiring.md'])
})
