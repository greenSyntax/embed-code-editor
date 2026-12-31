import { createRequire } from 'node:module'
import { join } from 'node:path'
import { _electron } from 'playwright-core'

/** Starts the built app with a sketch open. The profile path has a space, as it does on a real Mac. */
export async function launch(temp, sketch, env = {}) {
  const app = await _electron.launch({
    executablePath: createRequire(import.meta.url)('electron'),
    args: ['.', `--user-data-dir=${join(temp, 'test profile')}`],
    env: { ...process.env, EMBED_OPEN_SKETCH: sketch, ...env }
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  await page.locator('.view-line').first().waitFor()
  return { app, page }
}
