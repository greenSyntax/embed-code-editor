import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch, startBuild } from './launch.mjs'

// Uses its own downloads folder, so clearing it never touches the real one.
const SHARED = join(import.meta.dirname, '..', '.arduino')
let temp, root, app, page

const open = () => launch(temp, root, { EMBED_ARDUINO_DATA: join(temp, 'packages') })
before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'embed-settings-'))
  root = join(temp, 'Blink')
  await mkdir(root)
  await writeFile(join(root, 'Blink.ino'), 'void setup() {}\nvoid loop() {}\n')
  await mkdir(join(temp, 'packages', 'downloads', 'packages'), { recursive: true })
  await symlink(join(SHARED, 'data'), join(temp, 'packages', 'data'))
  await writeFile(join(temp, 'packages', 'downloads', 'packages', 'old.zip'), Buffer.alloc(3_000_000))
  // Settings that don't exist or make no sense must not break the app.
  await mkdir(join(temp, 'test profile'))
  await writeFile(join(temp, 'test profile', 'settings.json'), JSON.stringify({ preferences: { fontSize: 900, tabSize: 4, strange: true } }))
  ;({ app, page } = await open())
})

after(async () => {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {})
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const button = (name) => page.getByRole('button', { name, exact: true })
const popup = () => page.getByRole('dialog', { name: 'Settings' })
/** Opens a section of the pop-up, makes a change there, and goes back to the editor. */
const settings = async (section, change) => {
  await button('Settings').click()
  await popup().getByRole('button', { name: section, exact: true }).click()
  await change()
  await page.keyboard.press('Escape')
  await popup().waitFor({ state: 'detached' })
}
const turn = (section, name, on) => settings(section, () => toggle(name).setChecked(on))
const toggle = (name) => page.getByRole('switch', { name })
const saved = async () => JSON.parse(await readFile(join(temp, 'test profile', 'settings.json'), 'utf8')).preferences
const until = async (check) => {
  for (let i = 0; i < 50; i++) {
    if (await check()) return
    await page.waitForTimeout(100)
  }
  assert.fail(`never true: ${check}`)
}
const lineStyle = () => page.locator('.view-lines').evaluate((element) => getComputedStyle(element).fontSize)
/** Types on an empty line at the end of the file. */
const typeAtEnd = async (text) => {
  await page.locator('.view-line').last().click()
  // On a Mac, Command+End does nothing.
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End')
  await page.keyboard.type(text)
}

test('opens as a pop-up over the editor', async () => {
  await page.locator('.view-line').first().click()
  await button('Settings').click()
  await popup().getByRole('heading', { name: 'Appearance' }).waitFor()
  // Typing must not reach the code behind it.
  await page.keyboard.type('zzz')
  assert.doesNotMatch(await page.locator('.view-lines').innerText(), /zzz/)
  for (const name of ['Code help', 'Build', 'Serial Monitor', 'Storage', 'About us', 'Editor', 'Appearance']) {
    await popup().getByRole('button', { name, exact: true }).click()
    await popup().getByRole('heading', { name, exact: true }).waitFor()
    if (process.env.SCREENSHOT_SETTINGS) await page.screenshot({ path: `${process.env.SCREENSHOT_SETTINGS}-${name.split(' ')[0]}.png` })
  }
  await button('Close settings').click()
  await popup().waitFor({ state: 'detached' })
  await button('Settings').click()
  await page.mouse.click(40, 400)
  await popup().waitFor({ state: 'detached' })
  // The menu opens it too, and Close Tab closes only the pop-up.
  const send = (name) => app.evaluate(({ BrowserWindow }, command) => BrowserWindow.getAllWindows()[0].webContents.send('menu', command), name)
  await send('settings')
  await popup().waitFor()
  await send('close-tab')
  await popup().waitFor({ state: 'detached' })
  assert.equal(await page.locator('.tab').count(), 1)
})

test('changes the theme at once, and can follow the system', async () => {
  const colors = () => page.evaluate(() => {
    const color = (selector, part) => getComputedStyle(document.querySelector(selector))[part]
    return [color('main', 'backgroundColor'), color('.monaco-editor', 'backgroundColor'), color('.view-line span span', 'color')]
  })
  const DARK = ['rgb(20, 20, 20)', 'rgb(20, 20, 20)', 'rgb(243, 147, 231)']
  const LIGHT = ['rgb(255, 255, 255)', 'rgb(255, 255, 255)', 'rgb(163, 33, 155)']
  const shows = (wanted) => until(async () => JSON.stringify(await colors()) === JSON.stringify(wanted))
  const choose = (name) => settings('Appearance', () => page.getByRole('radio', { name }).check())
  assert.deepEqual(await colors(), DARK)
  await choose('Light')
  await shows(LIGHT)
  assert.equal((await saved()).theme, 'light')
  // The menus and window frame, which the system draws.
  assert.equal(await app.evaluate(({ nativeTheme }) => nativeTheme.shouldUseDarkColors), false)
  await choose('System')
  await shows(await app.evaluate(({ nativeTheme }) => nativeTheme.shouldUseDarkColors) ? DARK : LIGHT)
  assert.equal(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource), 'system')
  await choose('Dark')
  await shows(DARK)
})

test('changes the editor at once', async () => {
  assert.equal(await lineStyle(), '14px')
  await page.getByLabel('File details').getByText('4 spaces').waitFor()
  await settings('Editor', async () => {
    await page.getByLabel('Font size').selectOption('20')
    await until(async () => (await lineStyle()) === '20px')
    await page.getByLabel('Tab size').selectOption('8 spaces')
    await page.getByLabel('File details').getByText('8 spaces').waitFor()
    await page.getByLabel('Font size').selectOption('14')
  })
  await typeAtEnd(`// ${'word '.repeat(80)}`)
  const lines = await page.locator('.view-line').count()
  await turn('Editor', 'Wrap long lines', true)
  await until(async () => (await page.locator('.view-line').count()) > lines)
  assert.deepEqual(await saved(), { tabSize: 8, theme: 'dark', fontSize: 14, wordWrap: true })
  await turn('Editor', 'Wrap long lines', false)
})

test('saves automatically only when asked to', async () => {
  const file = () => readFile(join(root, 'Blink.ino'), 'utf8')
  await page.locator('.dot').waitFor()
  await page.waitForTimeout(1300)
  assert.doesNotMatch(await file(), /word/)
  await turn('Editor', 'Save automatically', true)
  await page.locator('.dot').waitFor({ state: 'detached' })
  assert.match(await file(), /word/)
  await typeAtEnd('\n// more')
  await until(async () => /more/.test(await file()))
})

test('turns off suggestions and live errors', async () => {
  const language = (status) => until(async () => (await page.evaluate(() => window.embed.languageState())).status === status)
  const list = page.locator('.suggest-widget.visible')
  await typeAtEnd('\nint x = 1')
  await page.locator('.squiggly-error').first().waitFor({ timeout: 40_000 })
  await turn('Code help', 'Errors while typing', false)
  await page.locator('.squiggly-error').first().waitFor({ state: 'detached' })
  await typeAtEnd(' + digitalR')
  await list.waitFor()
  await page.keyboard.press('Escape')
  await turn('Code help', 'Suggestions while typing', false)
  // With both off, nothing needs to read the code.
  await language('off')
  await typeAtEnd('ead(1) + digitalR')
  await page.waitForTimeout(800)
  assert.equal(await list.count(), 0)
  await turn('Code help', 'Suggestions while typing', true)
  await language('ready')
  // Until the server has read the board's files, it has nothing to suggest.
  for (let i = 0; i < 10 && !(await list.count()); i++) {
    await typeAtEnd('e')
    await page.waitForTimeout(1000)
    if (!(await list.count())) await page.keyboard.press('Backspace')
  }
  await list.waitFor()
  await page.keyboard.press('Escape')
  await typeAtEnd('ad(2);\n')
})

test('controls compiler warnings and the build output', async () => {
  const verify = async () => {
    await startBuild(app, page, 'Verify')
    await page.locator('.status', { hasText: 'Verified' }).waitFor({ timeout: 50_000 })
    return page.locator('.output-body').innerText()
  }
  // The editor adds the closing brace.
  await typeAtEnd('int f() { int unused; return 1; ')
  assert.doesNotMatch(await verify(), /avr-g\+\+|unused variable/)
  await settings('Build', async () => {
    await page.getByLabel('Compiler warnings').selectOption('All')
    await toggle('Show every build step').check()
  })
  const output = await verify()
  assert.match(output, /unused variable/)
  assert.match(output, /avr-g\+\+/)
})

test('shares the speed and line ending with the Serial Monitor', async () => {
  await button('Serial Monitor').click()
  const bar = page.getByLabel('Baud rate')
  await settings('Serial Monitor', () => page.getByLabel('Speed').selectOption('115200'))
  await until(async () => (await bar.inputValue()) === '115200')
  await bar.selectOption('57600')
  await until(async () => (await saved()).baud === 57600)
  await settings('Serial Monitor', async () => {
    assert.equal(await page.getByLabel('Speed').locator('option:checked').innerText(), '57600')
  })
})

test('shows and clears leftover downloads', async () => {
  await settings('Storage', async () => {
    await page.getByText('3 MB. Safe to clear.').waitFor()
    await button('Clear leftover downloads').click()
    await page.locator('.toast', { hasText: 'Freed 3 MB' }).waitFor()
    await page.getByText('Nothing to clear.').waitFor()
  })
  assert.deepEqual(await readdir(join(temp, 'packages', 'downloads')).catch(() => []), [])
})

test('says who made the app and how to reach them', async () => {
  await app.evaluate(({ shell }) => { shell.openExternal = async (url) => { globalThis.opened = url } })
  await settings('About us', async () => {
    assert.ok(await popup().locator('img').evaluate((image) => image.decode().then(() => image.naturalWidth > 0)))
    await page.getByRole('link', { name: 'greensyntax@zohomail.in' }).click()
    await until(() => app.evaluate(() => globalThis.opened === 'mailto:greensyntax@zohomail.in'))
  })
  // Other mail links, which could fill in a message, are refused.
  await page.evaluate(() => { window.open('mailto:someone@example.com?body=x') })
  await page.waitForTimeout(200)
  assert.equal(await app.evaluate(() => globalThis.opened), 'mailto:greensyntax@zohomail.in')
})

test('refuses values that make no sense, and remembers the rest', async () => {
  for (const change of [{ fontSize: 900 }, { warnings: 'all --verbose' }, { nothing: 1 }, null]) {
    await assert.rejects(page.evaluate((value) => window.embed.changePreferences(value), change), /can't be changed/)
  }
  const before = await saved()
  await until(async () => !(await page.locator('.dot').count()))
  await app.close()
  ;({ app, page } = await open())
  assert.deepEqual(await page.evaluate(() => window.embed.preferences()).then(({ tabSize, baud, warnings, autoSave }) => ({ tabSize, baud, warnings, autoSave })),
    { tabSize: 8, baud: 57600, warnings: 'all', autoSave: true })
  assert.deepEqual(await saved(), before)
})
