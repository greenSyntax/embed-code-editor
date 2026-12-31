import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch } from './launch.mjs'

// ESP32-C3 and some other boards name a processor that clangd doesn't know, which would stop it from reading anything.
// This changes the flags of an Arduino Uno into those, so the test doesn't need the ESP32 package.
const skip = process.platform === 'win32' && 'the stand-in is a shell script'
const exe = join(import.meta.dirname, '..', 'vendor', 'arduino-cli', `${process.platform}-${process.arch}`, 'arduino-cli')
let temp, app, page

before(async () => {
  if (skip) return
  temp = await mkdtemp(join(tmpdir(), 'embed-flags-'))
  const cli = join(temp, 'arduino-cli')
  await writeFile(cli, `#!/bin/sh
# Without exec, stopping this script would leave the real program running.
case "$1" in compile) ;; *) exec "${exe}" "$@" ;; esac
"${exe}" "$@"
code=$?
while [ $# -gt 0 ]; do
  if [ "$1" = "--build-path" ] && [ -f "$2/compile_commands.json" ]; then
    sed 's/"-mmcu=atmega328p"/"--target=riscv32-esp-elf", "-mtune=esp-base"/' "$2/compile_commands.json" > "$2/new.json"
    mv "$2/new.json" "$2/compile_commands.json"
  fi
  shift
done
exit $code
`, { mode: 0o755 })
  const root = join(temp, 'Blink')
  await mkdir(root)
  await writeFile(join(root, 'Blink.ino'), 'void setup() {\n  delay(1000)\n}\nvoid loop() {}\n')
  ;({ app, page } = await launch(temp, root, { EMBED_ARDUINO_CLI: cli }))
})

after(async () => {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {})
  if (temp) await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

test('finds errors for boards with an unknown processor name', { skip }, async () => {
  await page.getByRole('button', { name: 'Problems' }).click()
  await page.locator('.problem', { hasText: "Expected ';'" }).waitFor({ timeout: 40_000 })
  assert.deepEqual(await page.locator('.problem').allInnerTexts(), ["Expected ';' after expression\nBlink.ino:2"])
})
