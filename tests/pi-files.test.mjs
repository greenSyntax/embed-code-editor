import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fakePi } from './fake-pi.mjs'
import { launch } from './launch.mjs'

// A sketch is open, not a Python project: the Pi's files don't depend on what is open.
let temp, home, root, pi, app, page

before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'embed-pi-files-'))
  home = join(temp, 'pi home')
  root = join(temp, 'Blink')
  await mkdir(root)
  await writeFile(join(root, 'Blink.ino'), 'void setup() {}\nvoid loop() {}\n')
  await mkdir(join(home, 'projects', 'garden'), { recursive: true })
  await writeFile(join(home, 'projects', 'garden', 'pump.py'), 'print("pump")\n')
  await writeFile(join(home, 'notes for me.txt'), 'Water on Monday\n')
  await writeFile(join(home, 'photo.jpg'), Buffer.from([0xff, 0xd8, 0, 1]))
  await writeFile(join(home, 'locked.txt'), 'secret')
  await chmod(join(home, 'locked.txt'), 0)
  pi = await fakePi(home)
  ;({ app, page } = await launch(temp, root))
})

after(async () => {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {})
  await pi?.close()
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const button = (name) => page.getByRole('button', { name, exact: true })
const toast = (text) => page.locator('.toast', { hasText: text }).waitFor()
const files = () => page.getByRole('region', { name: 'Files on the Raspberry Pi' })
const item = (name) => files().getByRole('button', { name, exact: true })
const tab = (name) => page.locator('.tab', { hasText: name })
const gone = (path) => stat(path).then(() => false, () => true)
const save = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('menu', 'save'))
const until = async (check) => {
  for (let i = 0; i < 80; i++) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.fail(`never true: ${check}`)
}
const shot = (name) => process.env.SCREENSHOT_PI_FILES && page.screenshot({ path: `${process.env.SCREENSHOT_PI_FILES}-${name}.png` })
/** Chooses from the next menu. */
const nextMenu = (label) => app.evaluate(({ Menu }, wanted) => {
  const build = Menu.buildFromTemplate
  Menu.buildFromTemplate = (items) => {
    Menu.buildFromTemplate = build
    globalThis.shown = items.map((entry) => entry.label ?? '-')
    items.find((entry) => entry.label === wanted)?.click()
    return { popup: ({ callback }) => callback() }
  }
}, label)
const answer = (response) => app.evaluate(({ dialog }, value) => {
  dialog.showMessageBox = async (_window, options) => { globalThis.asked = options.message; return { response: value } }
}, response)

test('shows the files as soon as a Pi is connected', async () => {
  await button('File Explorer').click()
  await button('Open Devices').click()
  await button('Add Raspberry Pi').click()
  await page.getByRole('textbox', { name: 'Address', exact: true }).fill(`127.0.0.1:${pi.port}`)
  await page.getByLabel('User name').fill('pi')
  await page.getByLabel('Password').fill('berry')
  await button('Connect').click()
  await item('projects').waitFor()
  await files().getByRole('img', { name: 'Connected', exact: true }).waitFor()
  await item('notes for me.txt').waitFor()
  // The app's own key is in a hidden folder.
  assert.equal(await item('.ssh').count(), 0)
  await item('projects').click()
  await item('garden').click()
  await item('pump.py').waitFor()
})

test('opens a file and saves it back to the Pi', async () => {
  await item('pump.py').click()
  await tab('projects/garden/pump.py').waitFor()
  await page.locator('.view-line', { hasText: 'pump' }).click()
  await page.keyboard.press('End')
  await page.keyboard.type(' # changed é')
  await page.getByLabel('Unsaved changes').waitFor()
  // It shows at the top too, in place of "No device connected".
  const pill = page.locator('.toolbar .pill', { hasText: 'Raspberry Pi Zero W' })
  await pill.locator('span + .lucide-wifi').waitFor()
  await pill.getByRole('img', { name: 'Connected', exact: true }).waitFor()
  assert.equal(await page.locator('.pill', { hasText: 'No device' }).count(), 0)
  await shot('open')
  await save()
  await page.getByLabel('Unsaved changes').waitFor({ state: 'detached' })
  assert.equal(await readFile(join(home, 'projects', 'garden', 'pump.py'), 'utf8'), 'print("pump") # changed é\n')
})

test('refuses files that are not text or not allowed, and places outside the home folder', async () => {
  await item('photo.jpg').click()
  await toast("isn't a text file")
  await item('locked.txt').click()
  await toast("doesn't allow that")
  const call = (name, ...args) => page.evaluate(async ([method, rest]) => {
    const { chosen } = await window.embed.pis()
    return window.embed[method](chosen, ...rest)
  }, [name, args])
  for (const path of ['../Blink/Blink.ino', '/etc/passwd', '.ssh/authorized_keys', 'projects/../../x']) await assert.rejects(call('readPiFile', path), /not available here/)
  await assert.rejects(call('writePiFile', '.ssh/authorized_keys', 'x'), /not available here/)
  await assert.rejects(call('createPiFile', '', '../x', 'file'), /without slashes/)
  await assert.rejects(call('createPiFile', '', 'projects', 'folder'), /already exists/)
  await answer(0)
  await assert.rejects(call('deletePiFile', ''), /home folder can't be deleted/)
  await assert.rejects(call('deletePiFile', '..'), /not available here/)
})

test('creates, renames and deletes', async () => {
  await nextMenu('New Folder')
  await button('New file or folder on the Pi').click()
  assert.deepEqual(await app.evaluate(() => globalThis.shown), ['New File', 'New Folder'])
  await page.getByLabel('New folder name').fill('tools')
  await page.keyboard.press('Enter')
  await item('tools').waitFor()
  await nextMenu('New File')
  await files().getByRole('button', { name: 'Add to tools on the Pi' }).click()
  await page.getByLabel('New file name').fill('blink.py')
  await page.keyboard.press('Enter')
  await tab('tools/blink.py').waitFor()
  assert.equal(await readFile(join(home, 'tools', 'blink.py'), 'utf8'), '')

  await page.keyboard.type('x = 1')
  await nextMenu('Rename')
  await item('tools').click({ button: 'right' })
  await page.getByLabel('New name').fill('kit')
  await page.keyboard.press('Enter')
  // The open file moves along and keeps its unsaved text.
  await tab('kit/blink.py').waitFor()
  await save()
  await page.getByLabel('Unsaved changes').waitFor({ state: 'detached' })
  assert.equal(await readFile(join(home, 'kit', 'blink.py'), 'utf8'), 'x = 1')

  await answer(0)
  await nextMenu('Delete')
  await item('kit').click({ button: 'right' })
  await toast("isn't empty")
  await item('kit').click()
  await answer(1)
  await nextMenu('Delete')
  await item('blink.py').click({ button: 'right' })
  await until(() => app.evaluate(() => globalThis.asked === 'Delete kit/blink.py from the Raspberry Pi?'))
  assert.equal(await gone(join(home, 'kit', 'blink.py')), false)
  await answer(0)
  await nextMenu('Delete')
  await item('blink.py').click({ button: 'right' })
  await toast('Deleted blink.py')
  assert.ok(await gone(join(home, 'kit', 'blink.py')))
  await tab('kit/blink.py').waitFor({ state: 'detached' })
})

test('connects again after the connection was lost, and finds new files', async () => {
  pi.drop()
  const light = files().getByRole('img', { name: 'Not connected' })
  await light.waitFor()
  await writeFile(join(home, 'later.txt'), 'later')
  await until(async () => {
    await button('Refresh files on the Pi').click()
    return item('later.txt').waitFor({ timeout: 1000 }).then(() => true, () => false)
  })
  await files().getByRole('img', { name: 'Connected', exact: true }).waitFor()
  // The folders that were open still are.
  await item('pump.py').waitFor()
  await button('Devices').click()
  await button('New Python project').waitFor()
  await button('File Explorer').click()
  await item('pump.py').waitFor()
})

test('says so when a file cannot be saved, and keeps its text', async () => {
  await tab('pump.py').locator('button').first().click()
  await page.locator('.view-line').first().click()
  await page.keyboard.type('y')
  await pi.close()
  await save()
  await page.locator('.toast.error').waitFor()
  await files().getByRole('img', { name: 'Not connected' }).waitFor()
  await page.locator('.pill', { hasText: 'No device connected' }).waitFor()
  await shot('off')
  await page.getByLabel('Unsaved changes').waitFor()
})

test('connects again by itself, also after the app starts again', async () => {
  const { port } = pi
  pi = await fakePi(home, { port, hostKey: pi.hostKey })
  // The app tries every 15 seconds.
  await files().getByRole('img', { name: 'Connected', exact: true }).waitFor({ timeout: 25_000 })
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
  ;({ app, page } = await launch(temp, root))
  await button('Devices').click()
  await page.getByRole('region', { name: 'Raspberry Pi', exact: true }).getByRole('img', { name: 'Connected', exact: true }).waitFor()
  await shot('devices')
})
