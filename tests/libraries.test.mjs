import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch } from './launch.mjs'

// Real compiler, but a small library list and downloads served from this computer.
const SHARED = join(import.meta.dirname, '..', '.arduino')
let temp, data, server, app, page
let stall = false

async function makeZip(name, version, { depends = '', header = `${name}.h`, code = '' } = {}) {
  const folder = join(temp, 'source', `${name}-${version}`)
  await mkdir(join(folder, 'src'), { recursive: true })
  await writeFile(join(folder, 'library.properties'), [
    `name=${name}`, `version=${version}`, 'author=Test', 'maintainer=Test', `sentence=${name} library.`, 'paragraph=',
    'category=Other', 'url=', 'architectures=*', `depends=${depends}`, `includes=${header}`, ''
  ].join('\n'))
  await writeFile(join(folder, 'src', header), `#pragma once\n${code}\n`)
  const file = join(temp, `${name}-${version}.zip`)
  execFileSync('python3', ['-I', '-m', 'zipfile', '-c', file, `${name}-${version}`], { cwd: join(temp, 'source') })
  return file
}

before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'embed-libraries-'))
  data = join(temp, 'packages', 'data')
  await mkdir(data, { recursive: true })
  await symlink(join(SHARED, 'data', 'packages'), join(data, 'packages'))
  for (const name of await readdir(join(SHARED, 'data'))) {
    if (/^package_.*index\.json/.test(name)) await cp(join(SHARED, 'data', name), join(data, name))
  }

  server = createServer(async (request, response) => {
    if (stall) return
    // arduino-cli adds ?query=install to library downloads.
    response.end(await readFile(join(temp, new URL(request.url, 'http://localhost').pathname)))
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const release = async (name, version, options = {}) => {
    const archive = await readFile(await makeZip(name, version, options))
    return {
      name, version, author: 'Test', maintainer: 'Test', sentence: `${name} library.`, website: '', category: 'Other',
      architectures: ['*'], types: ['Contributed'], repository: '', providesIncludes: [options.header ?? `${name}.h`],
      ...(options.depends ? { dependencies: [{ name: options.depends }] } : {}),
      url: `http://127.0.0.1:${server.address().port}/${name}-${version}.zip`, archiveFileName: `${name}-${version}.zip`,
      size: archive.length, checksum: `SHA-256:${createHash('sha256').update(archive).digest('hex')}`
    }
  }
  await writeFile(join(data, 'library_index.json'), JSON.stringify({
    libraries: [
      await release('Climate', '1.9.0', { depends: 'Units', code: '#include <Units.h>' }),
      await release('Climate', '1.10.0', { depends: 'Units', code: '#include <Units.h>\nint climate();' }),
      await release('Units', '2.0.0'),
      await release('Motor', '1.0.0')
    ]
  }))
  await makeZip('Homemade', '0.1.0')

  const root = join(temp, 'Weather')
  await mkdir(root)
  await writeFile(join(root, 'Weather.ino'), '#include <Climate.h>\nvoid setup() {}\nvoid loop() {}\n')
  ;({ app, page } = await launch(temp, root, { EMBED_ARDUINO_DATA: join(temp, 'packages') }))
  // Keep test libraries out of the real Trash.
  await app.evaluate(({ shell }) => {
    shell.trashItem = async (path) => process.getBuiltinModule('fs').rmSync(path, { recursive: true })
  })
  await page.locator('.toolbar', { hasText: 'Arduino' }).waitFor()
  await page.waitForFunction(() => !document.querySelector('.toolbar').innerText.includes('Loading'))
})

after(async () => {
  await app?.close().catch(() => {})
  server?.closeAllConnections()
  server?.close()
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const button = (name) => page.getByRole('button', { name, exact: true })
const search = (text) => page.getByLabel('Search libraries', { exact: true }).fill(text)
const verify = async () => {
  await button('Verify').click()
  // The last result stays on screen until the new build starts.
  await button('Stop').waitFor()
}
const status = (text) => page.locator('.status', { hasText: text }).waitFor({ timeout: 50_000 })
const installed = (name) => existsSync(join(temp, 'packages', 'user', 'libraries', name))

test('goes from a missing library error to a working build', async () => {
  await verify()
  await status('Build failed')
  await button('Find library').click()
  assert.equal(await page.getByLabel('Search libraries', { exact: true }).inputValue(), 'Climate')
  const row = page.locator('.package', { hasText: 'Climate' })
  assert.match(await row.innerText(), /1\.10\.0[\s\S]*Also installs Units/)
  // Code suggestions learn about a library once it is installed.
  const header = () => page.evaluate(() => window.embed.askLanguage('hover', 'Weather.ino', 0, 12))
  assert.doesNotMatch(JSON.stringify(await header()) ?? '', /Climate\.h/)
  await button('Install Climate').click()
  await button('Remove Climate').waitFor()
  const toast = page.locator('.toast.success', { hasText: 'Climate installed' })
  await toast.waitFor()
  if (process.env.SCREENSHOT_TOAST) await page.screenshot({ path: process.env.SCREENSHOT_TOAST, animations: 'disabled' })
  await toast.waitFor({ state: 'detached', timeout: 6000 })
  let found = ''
  for (let attempt = 0; attempt < 20 && !found.includes('Climate.h'); attempt++) {
    found = JSON.stringify(await header()) ?? ''
    await page.waitForTimeout(250)
  }
  assert.match(found, /Climate\.h/)
  assert.ok(installed('Climate') && installed('Units'))
  await verify()
  await status('Verified')
})

test('cancels a download', async () => {
  await search('motor')
  stall = true
  await button('Install Motor').click()
  await button('Cancel').click()
  await page.locator('.task').waitFor({ state: 'detached' })
  assert.equal(await page.locator('.error').count(), 0)
  stall = false
  assert.ok(!installed('Motor'))
})

test('updates an older library', async () => {
  await search('')
  const file = join(temp, 'packages', 'user', 'libraries', 'Climate', 'library.properties')
  await writeFile(file, (await readFile(file, 'utf8')).replace('1.10.0', '1.9.0'))
  await page.evaluate(() => window.embed.libraries()).then((state) =>
    assert.equal(state.installed.find((item) => item.name === 'Climate').update, '1.10.0'))
  // Any change refreshes the list on screen.
  await search('motor')
  await button('Install Motor').click()
  await button('Remove Motor').waitFor()
  await search('')
  await button('Update to 1.10.0').click()
  await button('Update to 1.10.0').waitFor({ state: 'detached' })
  assert.match(await readFile(file, 'utf8'), /version=1\.10\.0/)
})

test('imports a ZIP file and adds its header once', async () => {
  await app.evaluate(({ dialog }, zip) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [zip] })
  }, join(temp, 'Homemade-0.1.0.zip'))
  await button('Import a ZIP file').click()
  await button('Include Homemade').click()
  await button('Include Homemade').click()
  if (process.env.SCREENSHOT_LIBRARIES) await page.screenshot({ path: process.env.SCREENSHOT_LIBRARIES })
  await verify()
  await status('Verified')
  const code = await readFile(join(temp, 'Weather', 'Weather.ino'), 'utf8')
  assert.equal(code.match(/#include <Homemade\.h>/g).length, 1)
})

test('removes an imported library only after confirmation', async () => {
  const answer = (response) => app.evaluate(({ dialog }, value) => { dialog.showMessageBox = async () => ({ response: value }) }, response)
  await answer(1)
  await button('Remove Homemade').click()
  await page.locator('.task').waitFor({ state: 'detached' })
  assert.ok(installed('Homemade') || installed('Homemade-0.1.0'))
  await answer(0)
  await button('Remove Homemade').click()
  await button('Remove Homemade').waitFor({ state: 'detached' })
  assert.ok(!installed('Homemade') && !installed('Homemade-0.1.0'))
})

test('only installs names from the library list', async () => {
  const message = await page.evaluate(() => window.embed.installLibrary('--git-url').catch((error) => error.message))
  assert.match(message, /isn't in the library list/)
})
