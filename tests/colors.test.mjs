import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch } from './launch.mjs'

const FILES = {
  'settings.json': '{\n  "name": "garden",\n  "pump": { "pin": 17, "on": true }\n}\n',
  'start.sh': '#!/bin/bash\n# Starts the pump\nif [ -f pump.py ]; then\n  echo "Starting" $NAME\nfi\n',
  'compose.yaml': 'name: garden\npins: 17\n',
  'platformio.ini': '[env:uno]\nboard = uno\n',
  'page.html': '<p class="big">Hello</p>\n',
  'install': '#!/usr/bin/env bash\nif true; then\n  echo hi\nfi\n',
  'server.js': "// Serves the page\nconst http = require('http')\nhttp.listen(8080, null)\n",
  'pump.ts': 'interface Pump { pin: number }\nexport const on = (pump: Pump): boolean => start(`pin ${pump.pin}`, true)\n',
  serve: '#!/usr/bin/env node\nconst port = 80\n',
  'notes.txt': 'if this then that\n'
}
let temp, app, page

before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'embed-colors-'))
  const root = join(temp, 'Blink')
  await mkdir(root)
  await writeFile(join(root, 'Blink.ino'), 'void setup() {}\nvoid loop() {}\n')
  for (const [name, text] of Object.entries(FILES)) await writeFile(join(root, name), text)
  ;({ app, page } = await launch(temp, root))
})

after(async () => {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {})
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const DARK = { text: 'rgb(255, 255, 255)', keyword: 'rgb(243, 147, 231)', name: 'rgb(99, 189, 255)', string: 'rgb(117, 213, 99)', number: 'rgb(245, 182, 107)', comment: 'rgb(138, 143, 152)', type: 'rgb(111, 217, 210)' }
const LIGHT = { text: 'rgb(27, 28, 31)', keyword: 'rgb(163, 33, 155)', name: 'rgb(10, 95, 194)', string: 'rgb(35, 117, 26)', number: 'rgb(152, 84, 0)', comment: 'rgb(103, 108, 117)', type: 'rgb(8, 112, 122)' }
const EXPECTED = {
  'settings.json': { '"name"': 'name', '"garden"': 'string', 17: 'number', true: 'number' },
  'start.sh': { '# Starts the pump': 'comment', if: 'keyword', '"Starting"': 'string', $NAME: 'name' },
  'compose.yaml': { garden: 'string', 17: 'number' },
  'platformio.ini': { 'env:uno': 'keyword', board: 'name' },
  'page.html': { p: 'keyword', class: 'name', '"big"': 'string' },
  install: { if: 'keyword' },
  'server.js': { '// Serves the page': 'comment', const: 'keyword', require: 'name', "'http'": 'string', 8080: 'number', null: 'number' },
  'pump.ts': { interface: 'keyword', export: 'keyword', Pump: 'type', start: 'name', true: 'number' },
  serve: { const: 'keyword', 80: 'number' },
  'notes.txt': { 'if this then that': 'text' }
}

for (const [scheme, colors] of [['dark', DARK], ['light', LIGHT]]) {
  test(`colors JSON, shell and other files in the ${scheme} theme`, async () => {
    await page.emulateMedia({ colorScheme: scheme })
    for (const [name, tokens] of Object.entries(EXPECTED)) {
      await page.locator('.sidebar').getByRole('button', { name, exact: true }).click()
      await page.locator('.tab[data-active=true]', { hasText: name }).waitFor()
      for (const [text, kind] of Object.entries(tokens)) {
        // Colors arrive just after the text.
        await page.waitForFunction(([wanted, color]) => [...document.querySelectorAll('.view-line span span')]
          .some((span) => span.textContent.replaceAll('\u00a0', ' ').trim() === wanted.trim() && getComputedStyle(span).color === color), [text, colors[kind]], { timeout: 5000 })
          .catch(async () => assert.fail(`${name}: ${text} is not ${kind}. ${JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.view-line span span')].map((s) => [s.textContent, getComputedStyle(s).color])))}`))
      }
      if (process.env.SCREENSHOT_COLORS) await page.screenshot({ path: `${process.env.SCREENSHOT_COLORS}-${scheme}-${name}.png` })
    }
  })
}
