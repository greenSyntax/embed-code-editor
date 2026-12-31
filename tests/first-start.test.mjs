import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch } from './launch.mjs'

// The folder for board packages is empty, as after installing the app.
let temp, app, page

before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'embed-first-'))
  const root = join(temp, 'Blink')
  await mkdir(root)
  await writeFile(join(root, 'Blink.ino'), 'void setup() {}\nvoid loop() {}\n')
  await writeFile(join(temp, 'offline'), '')
  ;({ app, page } = await launch(temp, root, {
    EMBED_ARDUINO_DATA: join(temp, 'packages dir'), EMBED_ARDUINO_CLI: join(import.meta.dirname, 'fake-cli.py'), FAKE_CLI_FOLDER: temp
  }))
})

after(async () => {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {})
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

test('says what to do when the board list cannot be downloaded', async () => {
  await page.locator('.toast', { hasText: "couldn't be downloaded. Check your internet connection." }).waitFor()
  await page.locator('.toolbar', { hasText: 'Loading boards' }).waitFor()
})

test('sets up with one command at a time, then shows the boards', async () => {
  await rm(join(temp, 'offline'))
  await writeFile(join(temp, 'commands.txt'), '')
  await page.locator('.toast').getByRole('button', { name: 'Try again' }).click()
  await page.getByRole('button', { name: 'Boards', exact: true }).click()
  await page.getByRole('button', { name: 'Install Arduino AVR Boards' }).waitFor()
  assert.equal(await page.locator('.toast').count(), 0)
  // Detection starts too, once the setup is done.
  let commands
  for (let i = 0; i < 200; i++) {
    commands = (await readFile(join(temp, 'commands.txt'), 'utf8')).trim().split('\n')
    if (commands.includes('ready board list')) break
    await page.waitForTimeout(100)
  }
  assert.deepEqual(commands.filter((line) => line.startsWith('empty')), ['empty core search'])
  assert.ok(commands.includes('ready board list'))
})
