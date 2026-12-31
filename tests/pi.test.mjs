import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import ssh2 from 'ssh2'
import { fakePi } from './fake-pi.mjs'
import { launch } from './launch.mjs'

let temp, home, root, pi, app, page

before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'embed-pi-'))
  home = join(temp, 'pi home')
  root = join(temp, 'Garden')
  await mkdir(join(root, 'parts'), { recursive: true })
  await writeFile(join(root, 'main.py'), 'from parts.greeting import hello\nhello("Pi")\n')
  await writeFile(join(root, 'parts', 'greeting.py'), 'def hello(name):\n    print(f"Hello {name}")\n')
  await writeFile(join(root, 'old.txt'), 'old')
  pi = await fakePi(home)
  // Keeps the tests away from the person's own SSH keys and settings.
  await mkdir(join(temp, 'bin'))
  await writeFile(join(temp, 'bin', 'ssh'), '#!/bin/sh\necho "$@" > "$HOME/asked.txt"\necho "identityfile ~/.ssh/id_missing"\necho "identityfile ~/.ssh/my key"\n')
  await chmod(join(temp, 'bin', 'ssh'), 0o755)
  await mkdir(join(temp, '.ssh'))
  ;({ app, page } = await launch(temp, root, { HOME: temp, SSH_AUTH_SOCK: '', PATH: `${join(temp, 'bin')}:${process.env.PATH}` }))
})

after(async () => {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {})
  await pi?.close()
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const button = (name) => page.getByRole('button', { name, exact: true })
const toast = (text) => page.locator('.toast', { hasText: text }).waitFor()
const status = (text) => page.locator('.status', { hasText: text }).waitFor()
const output = () => page.locator('.output-body pre').innerText()
const remote = (path) => join(home, 'embed', 'Garden', path)
const exists = (path) => stat(path).then(() => true, () => false)
const until = async (check) => {
  for (let i = 0; i < 80; i++) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.fail(`never true: ${check}`)
}
const shot = (name) => process.env.SCREENSHOT_PI && page.screenshot({ path: `${process.env.SCREENSHOT_PI}-${name}.png` })
/** Replaces the main program, as if it was typed. */
const program = async (text) => {
  await writeFile(join(root, 'main.py'), text)
  await page.reload()
  await page.locator('.view-line').first().waitFor()
  await page.locator('.pill', { hasText: 'Raspberry Pi Zero W' }).waitFor()
}
const FOREVER = `import time
print("Working", flush=True)
try:
    while True:
        time.sleep(0.05)
finally:
    open("cleaned.txt", "w").write("yes")
`

test('asks for a Raspberry Pi, and has nothing for boards', async () => {
  await page.locator('.pill', { hasText: 'Add a Raspberry Pi' }).waitFor()
  assert.equal(await button('Flush').count(), 0)
  await button('Run').click()
  await toast('Add your Raspberry Pi first')
})

test("adds a Pi without a password, with the person's own SSH key", async () => {
  const address = `127.0.0.1:${pi.port}`
  const add = () => page.evaluate((host) => window.embed.addPi(host, 'pi', ''), address)
  await assert.rejects(add(), /No SSH key was found/)
  const mine = join(temp, '.ssh', 'my key')
  await writeFile(mine, ssh2.utils.generateKeyPairSync('ed25519', { passphrase: 'secret', cipher: 'aes256-cbc' }).private)
  await assert.rejects(add(), /locked with a passphrase/)
  const key = ssh2.utils.generateKeyPairSync('ed25519', { comment: 'mine' })
  await writeFile(mine, key.private)
  await assert.rejects(add(), /did not accept this computer's SSH key/)
  await mkdir(join(home, '.ssh'), { recursive: true })
  await writeFile(join(home, '.ssh', 'authorized_keys'), `${key.public}\n`)
  await button('Add Raspberry Pi').click()
  await page.getByRole('textbox', { name: 'Address', exact: true }).fill(address)
  await page.getByLabel('User name').fill('pi')
  await shot('key')
  await button('Connect').click()
  await toast('Connected to Raspberry Pi Zero W')
  assert.equal((await readFile(join(temp, 'asked.txt'), 'utf8')).trim(), `-G -l pi -p ${pi.port} -- 127.0.0.1`)
  // Removing it takes away only the app's own key.
  await button('Devices').click()
  await button('Remove Raspberry Pi Zero W Rev 1.1').click()
  await toast('removed')
  assert.equal(await readFile(join(home, '.ssh', 'authorized_keys'), 'utf8'), `${key.public}\n`)
  await rm(join(home, '.ssh', 'authorized_keys'))
  await page.locator('.pill', { hasText: 'Add a Raspberry Pi' }).waitFor()
})

test('adds a Pi with a password that is not saved', async () => {
  await button('Add Raspberry Pi').click()
  await page.getByRole('textbox', { name: 'Address', exact: true }).fill(`127.0.0.1:${pi.port}`)
  await page.getByLabel('User name').fill('pi')
  await page.getByLabel('Password').fill('wrong')
  await button('Connect').click()
  await toast('did not accept the user name or password')
  assert.equal(await page.getByLabel('Password').inputValue(), '')
  await shot('add')
  await page.getByLabel('Password').fill('berry')
  await button('Connect').click()
  await toast('Connected to Raspberry Pi Zero W')
  await page.locator('.pill', { hasText: 'Raspberry Pi Zero W' }).waitFor()
  const profile = join(temp, 'test profile')
  assert.doesNotMatch(await readFile(join(profile, 'settings.json'), 'utf8'), /berry"|wrong/)
  assert.equal((await stat(join(profile, 'pi-key'))).mode & 0o777, 0o600)
  assert.match(await readFile(join(home, '.ssh', 'authorized_keys'), 'utf8'), /^ssh-ed25519 \S+ embed-code-editor\n$/)
  assert.doesNotMatch(JSON.stringify(await page.evaluate(() => window.embed.pis())), /fingerprint/)
})

test('refuses addresses and names that are not what they should be', async () => {
  const add = (...args) => page.evaluate((a) => window.embed.addPi(...a), args)
  await assert.rejects(add('-oProxyCommand=x', 'pi', 'a'), /Use an address/)
  await assert.rejects(add('pi.local; rm', 'pi', 'a'), /Use an address/)
  await assert.rejects(add('127.0.0.1:99999', 'pi', 'a'), /Use an address/)
  await assert.rejects(add('127.0.0.1', 'pi; ls', 'a'), /user name/)
  await assert.rejects(page.evaluate(() => window.embed.choosePi('other')), /no longer in the list/)
})

test('sends the project and shows what it prints', async () => {
  await button('Run').click()
  await status('Finished')
  assert.equal(await output(), 'Hello Pi\n')
  assert.equal(await exists(remote('old.txt')), true)
  // Files the program made stay. Files deleted here go.
  await writeFile(remote('log.csv'), '1')
  await unlink(join(root, 'old.txt'))
  await button('Run').click()
  await until(async () => !(await exists(remote('old.txt'))))
  await status('Finished')
  assert.equal(await exists(remote('log.csv')), true)
})

test('shows output while the program runs, and stops it cleanly', async () => {
  await program(FOREVER)
  await button('Run').click()
  await status('Running')
  await page.locator('.output-body pre', { hasText: 'Working' }).waitFor()
  await shot('running')
  assert.equal(await exists(remote('cleaned.txt')), false)
  await button('Stop').click()
  await status('Stopped')
  assert.equal(await output(), 'Working\n')
  assert.equal(await readFile(remote('cleaned.txt'), 'utf8'), 'yes')
})

test('ends a program that ignores being stopped', async () => {
  await program('import os, signal, time\nsignal.signal(signal.SIGINT, signal.SIG_IGN)\nprint(os.getpid())\nwhile True:\n    time.sleep(1)\n')
  await button('Run').click()
  await page.locator('.output-body pre', { hasText: /^\d+/ }).waitFor()
  const id = Number(await output())
  await button('Stop').click()
  await status('Stopped')
  await until(() => { try { process.kill(id, 0) } catch { return true } })
})

test('shows where a program failed', async () => {
  await program('from parts.greeting import hello\n\nhello("Pi")\nprint(1 / 0)\n')
  await button('Run').click()
  await status('Program failed')
  await toast('ZeroDivisionError: division by zero')
  assert.match(await output(), /Hello Pi[\s\S]*Traceback/)
  await button('Problems').or(page.getByRole('button', { name: /^Problems/ })).first().click()
  await page.locator('.problem', { hasText: 'main.py:4' }).click()
  await page.locator('.status-bar', { hasText: 'Line 4:1' }).waitFor()
  await shot('failed')
  await program('import nothing_here\n')
  await button('Run').click()
  await toast('Install nothing_here on the Raspberry Pi first')
})

test('finds mistakes before anything is sent', async () => {
  await program('import missing_on_this_computer\nif True\n    print("never")\n')
  await button('Run').click()
  await page.locator('.problem', { hasText: 'main.py:2' }).waitFor()
  assert.doesNotMatch(await readFile(remote('main.py'), 'utf8'), /never/)
})

test('a lost connection stops the program on the Pi', async () => {
  await rm(remote('cleaned.txt'))
  await program(FOREVER)
  await button('Run').click()
  await page.locator('.output-body pre', { hasText: 'Working' }).waitFor()
  pi.drop()
  await toast('connection to the Raspberry Pi was lost')
  await until(() => exists(remote('cleaned.txt')))
  await button('Run').waitFor()
})

test('shows which variable uses each pin', async () => {
  await program(`from gpiozero import LED, Button, DistanceSensor, LEDBoard
import RPi.GPIO as GPIO
BUZZER = 22
# other = LED(9)
led = LED(17)
button = Button(pin="GPIO2")
eye = DistanceSensor(echo=24, trigger=23)
lights = LEDBoard(5, 6)
places = LED("BOARD40")
GPIO.setup(BUZZER, GPIO.OUT)
print("LED(11)")
`)
  await button('Visualization').click()
  await page.getByRole('figure', { name: 'Drawing of Raspberry Pi Zero W Rev 1.1' }).waitFor()
  const list = () => page.locator('.pin-list li').evaluateAll((items) => Object.fromEntries(items.map((item) => [
    item.querySelector('strong').textContent, [...item.querySelector('span').childNodes].map((node) => node.textContent).join(' ').trim()
  ])))
  await until(async () => (await list()).GP17)
  assert.deepEqual(await list(), {
    GP2: 'button Input', GP5: 'lights Output', GP6: 'lights Output', GP17: 'led Output', GP21: 'places Output',
    GP22: 'BUZZER Output', GP23: 'eye trigger Output', GP24: 'eye echo Input'
  })
  await shot('pins')
  await writeFile(join(root, 'main.py'), 'import RPi.GPIO as GPIO\nGPIO.setmode(GPIO.BOARD)\nGPIO.setup(11, GPIO.IN)\nGPIO.setup([13, 15], GPIO.OUT)\n')
  await page.reload()
  await button('Visualization').click()
  await until(async () => (await list()).GP22)
  assert.deepEqual(await list(), { GP17: 'Input', GP22: 'Output', GP27: 'Output' })
})

test('keeps main.py, which is what runs', async () => {
  await assert.rejects(page.evaluate(() => window.embed.renameFile('main.py', 'app.py')), /keep that name/)
  await assert.rejects(page.evaluate(() => window.embed.deleteFile('main.py')), /needs this file/)
})

test('creates a Python project', async () => {
  await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }) }, join(temp, 'Porch'))
  await app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu().items.find((item) => item.label === 'File').submenu.items.find((item) => item.label === 'New Python Project').click()
  })
  await page.locator('.title h1', { hasText: 'Porch' }).waitFor()
  await page.locator('.tab', { hasText: 'main.py' }).waitFor()
  await page.locator('.view-line', { hasText: 'led = LED(17)' }).waitFor()
  await shot('new')
})

test('sends nothing to a different computer at the same address', async () => {
  const { port } = pi
  await pi.close()
  pi = await fakePi(join(temp, 'other home'), { port })
  await button('Run').click()
  await toast('not the same Raspberry Pi')
  assert.equal(await exists(join(temp, 'other home', 'embed')), false)
})

test('closing the app stops the program, and removing a Pi takes the key off it', async () => {
  const { port } = pi
  await pi.close()
  await rm(join(home, 'embed'), { recursive: true })
  pi = await fakePi(home, { port })
  await page.evaluate(() => window.embed.pis()).then(({ pis }) => page.evaluate((id) => window.embed.removePi(id), pis[0].id))
  // The stand-in has a new identity now, so its old entry could not be cleaned.
  await page.evaluate((address) => window.embed.addPi(address, 'pi', 'berry'), `127.0.0.1:${port}`)
  assert.equal((await readFile(join(home, '.ssh', 'authorized_keys'), 'utf8')).trim().split('\n').length, 1)
  await page.evaluate(() => window.embed.writeFile('main.py', `import time
try:
    open("working.txt", "w").close()
    while True:
        time.sleep(0.05)
finally:
    open("cleaned.txt", "w").write("yes")
`))
  void page.evaluate(() => window.embed.runOnPi()).catch(() => {})
  const cleaned = join(home, 'embed', 'Porch', 'cleaned.txt')
  const working = join(home, 'embed', 'Porch', 'working.txt')
  await until(() => exists(working))
  await page.evaluate(() => window.embed.stopBuild())
  await until(() => exists(cleaned))
  await until(() => page.evaluate(() => window.embed.pis().then(({ pis }) => window.embed.removePi(pis[0].id))).then(({ pis }) => pis.length === 0))
  assert.equal((await readFile(join(home, '.ssh', 'authorized_keys'), 'utf8')).trim(), '')

  await page.evaluate((address) => window.embed.addPi(address, 'pi', 'berry'), `127.0.0.1:${port}`)
  await rm(cleaned)
  await rm(working)
  void page.evaluate(() => window.embed.runOnPi()).catch(() => {})
  await until(() => exists(working))
  assert.equal(await exists(cleaned), false)
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
  await until(() => exists(cleaned))
})
