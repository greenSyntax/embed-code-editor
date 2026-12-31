// Draws build/icon.png, the 1024px app icon, from Assets/Images/app_icon_colored.png.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'

const project = resolve(import.meta.dirname, '..')
const source = await readFile(join(project, 'Assets', 'Images', 'app_icon_colored.png'), 'base64')
const temp = await mkdtemp(join(tmpdir(), 'embed-icon-'))
await writeFile(join(temp, 'main.js'), "const { app, BrowserWindow } = require('electron'); app.whenReady().then(() => new BrowserWindow({ show: false }).loadURL('about:blank'))")
const app = await _electron.launch({
  executablePath: createRequire(import.meta.url)('electron'),
  args: [join(temp, 'main.js'), `--user-data-dir=${join(temp, 'profile')}`]
})
try {
  const page = await app.firstWindow()
  const url = await page.evaluate(async (data) => {
    const image = new Image()
    image.src = `data:image/png;base64,${data}`
    await image.decode()
    const canvas = Object.assign(document.createElement('canvas'), { width: 1024, height: 1024 })
    const context = canvas.getContext('2d')
    context.imageSmoothingQuality = 'high'
    // Apple's icon grid: an 824px tile centered in 1024px.
    context.fillStyle = '#14171f'
    context.beginPath()
    context.roundRect(100, 100, 824, 824, 186)
    context.fill()
    context.drawImage(image, 222, 222, 580, 580)
    return canvas.toDataURL('image/png')
  }, source)
  await mkdir(join(project, 'build'), { recursive: true })
  await writeFile(join(project, 'build', 'icon.png'), Buffer.from(url.split(',')[1], 'base64'))
  console.log('Wrote build/icon.png')
} finally {
  await app.close()
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
