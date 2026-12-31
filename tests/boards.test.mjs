import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch, sketchMenu, startBuild } from './launch.mjs'

// Uses a separate package folder, filled from files "npm run setup" already downloaded.
const SHARED = join(import.meta.dirname, '..', '.arduino')
let temp, packages, server, origin, app, page
let stall = false

before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'embed-boards-'))
  packages = join(temp, 'packages dir')
  const clone = { recursive: true, mode: constants.COPYFILE_FICLONE }
  await mkdir(join(packages, 'data', 'packages'), { recursive: true })
  // Settings can clear these. Then the package is downloaded, which needs the internet.
  if (existsSync(join(SHARED, 'downloads'))) await cp(join(SHARED, 'downloads'), join(packages, 'downloads'), clone)
  await cp(join(SHARED, 'data', 'packages', 'builtin'), join(packages, 'data', 'packages', 'builtin'), clone)
  for (const name of await readdir(join(SHARED, 'data'))) {
    if (/index\.json/.test(name)) await cp(join(SHARED, 'data', name), join(packages, 'data', name), clone)
  }

  // A tiny custom board package.
  const platform = join(temp, 'acme')
  await mkdir(platform)
  await writeFile(join(platform, 'boards.txt'), 'rocket.name=Acme Rocket\nrocket.build.board=ROCKET\n')
  await writeFile(join(platform, 'platform.txt'), 'name=Acme Boards\nversion=1.0.0\n')
  execFileSync('tar', ['-czf', join(temp, 'acme.tar.gz'), '-C', temp, 'acme'])
  const archive = await readFile(join(temp, 'acme.tar.gz'))
  server = createServer((request, response) => {
    if (request.url === '/package_acme_index.json') {
      response.end(JSON.stringify({
        packages: [{
          name: 'acme', maintainer: 'Acme', websiteURL: '', email: '', help: { online: '' }, tools: [],
          platforms: [{
            name: 'Acme Boards', architecture: 'avr', version: '1.0.0', category: 'Contributed',
            url: `${origin}/acme.tar.gz`, archiveFileName: 'acme.tar.gz', size: String(archive.length),
            checksum: `SHA-256:${createHash('sha256').update(archive).digest('hex')}`,
            boards: [{ name: 'Acme Rocket' }], toolsDependencies: []
          }]
        }]
      }))
    } else if (request.url === '/acme.tar.gz') {
      if (!stall) response.end(archive)
    } else response.writeHead(404).end()
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  origin = `http://127.0.0.1:${server.address().port}`

  const root = join(temp, 'Blink')
  await mkdir(root)
  await writeFile(join(root, 'Blink.ino'), 'void setup() { pinMode(LED_BUILTIN, OUTPUT); }\nvoid loop() {}\n')
  ;({ app, page } = await launch(temp, root, { EMBED_ARDUINO_DATA: packages }))
  await page.getByRole('button', { name: 'Choose a board' }).click()
})

after(async () => {
  await app?.close().catch(() => {})
  server?.closeAllConnections()
  server?.close()
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const button = (name) => page.getByRole('button', { name, exact: true })
const addSource = async (url) => {
  await page.getByLabel('Board package address').fill(url)
  await button('Add package address').click()
}

test('offers popular boards with their download size', async () => {
  for (const name of ['Install Arduino AVR Boards', 'Install ESP32', 'Install ESP8266 (NodeMCU)']) await button(name).waitFor()
  assert.match(await page.locator('.package', { hasText: 'Espressif' }).first().innerText(), /about [\d.]+ GB/)
  if (process.env.SCREENSHOT_BOARDS) await page.screenshot({ path: process.env.SCREENSHOT_BOARDS })
})

test('will not compile until a board is chosen', async () => {
  await sketchMenu(app, 'Verify')
  const error = page.locator('.toast.error', { hasText: 'Choose a board first.' })
  await error.waitFor()
  if (process.env.SCREENSHOT_ERROR) await page.screenshot({ path: process.env.SCREENSHOT_ERROR, animations: 'disabled' })
  await error.getByLabel('Dismiss').click()
  await error.waitFor({ state: 'detached' })
})

test('installs a package, then compiles for the chosen board', async () => {
  await button('Install Arduino AVR Boards').click()
  await button('Arduino Mega or Mega 2560').or(page.locator('summary', { hasText: 'Arduino AVR Boards' })).first().waitFor({ timeout: 150_000 })
  await page.getByLabel('Search boards').fill('mega 2560')
  await button('Arduino Mega or Mega 2560').click()
  await page.locator('.toolbar', { hasText: 'Arduino Mega or Mega 2560' }).waitFor()
  await startBuild(app, page, 'Verify')
  await page.locator('.status', { hasText: 'Verified' }).waitFor({ timeout: 50_000 })
  assert.match(await page.locator('.output-body').innerText(), /of 253,952 bytes/)
  await page.getByLabel('Search boards').fill('')
})

test('refuses addresses that are unsafe or are not package lists', async () => {
  await addSource('http://example.com/package_x_index.json')
  await page.locator('.error', { hasText: 'https://' }).waitFor()
  await addSource(`${origin}/package_missing_index.json`)
  await page.locator('.error', { hasText: "didn't return a board package list" }).waitFor()
  assert.equal(await page.locator('.source').count(), 0)
})

test('adds a custom package, cancels its download, then installs it', async () => {
  await addSource(`${origin}/package_acme_index.json`)
  await page.locator('.source').waitFor()
  await page.getByLabel('Search boards').fill('rocket')
  stall = true
  await button('Install Acme Boards').click()
  await button('Cancel').click()
  await page.locator('.task').waitFor({ state: 'detached' })
  assert.equal(await page.locator('.error').count(), 0)
  stall = false
  await button('Install Acme Boards').click()
  await button('Acme Rocket').click()
  await page.locator('.toolbar', { hasText: 'Acme Rocket' }).waitFor()
  const saved = JSON.parse(await readFile(join(temp, 'test profile', 'settings.json'), 'utf8'))
  assert.deepEqual(saved, { board: { name: 'Acme Rocket', fqbn: 'acme:avr:rocket' }, boardSources: [`${origin}/package_acme_index.json`] })
})

test('removes a package only after confirmation', async () => {
  const answer = (response) => app.evaluate(({ dialog }, value) => { dialog.showMessageBox = async () => ({ response: value }) }, response)
  const folder = join(packages, 'data', 'packages', 'acme', 'hardware', 'avr', '1.0.0')
  await answer(1)
  await button('Remove Acme Boards').click()
  await page.locator('.task').waitFor({ state: 'detached' })
  assert.ok(existsSync(folder))
  await answer(0)
  await button('Remove Acme Boards').click()
  await button('Install Acme Boards').waitFor()
  assert.ok(!existsSync(folder))
  await button('Choose a board').waitFor()
})
