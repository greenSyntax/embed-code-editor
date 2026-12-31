import { createRequire } from 'node:module'
import { join } from 'node:path'
import { _electron } from 'playwright-core'

/** Chooses an item in the app's Sketch menu. */
export const sketchMenu = (app, label) => app.evaluate(({ Menu }, name) => {
  const { submenu } = Menu.getApplicationMenu().items.find((item) => item.label === 'Sketch')
  submenu.items.find((item) => item.label === name).click()
}, label)

/** Starts Verify or Upload. Waits for the new build, because the last result is shown until then. */
export async function startBuild(app, page, label) {
  await sketchMenu(app, label)
  await page.getByRole('button', { name: 'Stop', exact: true }).waitFor()
}

/** Presses the console's copy button and gives the copied text, without touching the real clipboard. */
export async function copyConsole(app, page) {
  await app.evaluate(({ clipboard }) => {
    globalThis.copied = null
    clipboard.writeText = (text) => { globalThis.copied = text }
  })
  await page.getByRole('button', { name: 'Copy console' }).click()
  await page.locator('.toast', { hasText: /Copied to the clipboard|nothing to copy/ }).last().waitFor()
  return app.evaluate(() => globalThis.copied)
}

/** Starts the built app with a sketch open. The profile path has a space, as it does on a real Mac. */
export async function launch(temp, sketch, env = {}) {
  const app = await _electron.launch({
    // Otherwise Playwright decides between light and dark, not the app.
    colorScheme: 'no-override',
    executablePath: createRequire(import.meta.url)('electron'),
    args: ['.', `--user-data-dir=${join(temp, 'test profile')}`],
    env: { ...process.env, EMBED_OPEN_SKETCH: sketch, ...env }
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  await page.locator('.view-line').first().waitFor()
  return { app, page }
}
