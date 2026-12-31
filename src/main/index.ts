import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, shell } from 'electron'
import type { IpcMainEvent, IpcMainInvokeEvent, MenuItemConstructorOptions } from 'electron'
import type { Board, BoardsState, MenuCommand, Sketch, ToolProgress, UnsavedChoice } from '../shared/api'
import {
  addSource, boardsState, chooseBoard, currentBoard, installPackage, refreshBoards,
  removePackage, removeSource
} from './boards'
import { isBuilding, stopBuild, verifySketch } from './build'
import { cancelToolChange, stopToolTasks, toolsBusy } from './cli'
import { deviceState, restartDevices, stopWatchingDevices, watchDevices } from './devices'
import {
  importLibrary, installLibrary, librariesState, refreshLibraries, removeLibrary, searchLibraries
} from './libraries'
import { createFile, createSketch, gitBranch, loadSketch, readSketchFile, writeSketchFile } from './sketch'

const isMac = process.platform === 'darwin'

let window: BrowserWindow | null = null
let sketchRoot: string | null = null
let hasUnsaved = false
let quitting = false
let closeMeansQuit = false

/** Used in development. Released apps get their icon from the installer build. */
const iconPath = (): string => join(app.getAppPath(), 'build', 'icon.png')

const send = (command: MenuCommand): void => window?.webContents.send('menu', command)

function createWindow(): void {
  window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 860,
    minHeight: 540,
    show: false,
    title: 'Embed Code Editor',
    ...(isMac || app.isPackaged ? {} : { icon: iconPath() }),
    // Frosted glass: vibrancy on macOS, acrylic on Windows 11, solid elsewhere.
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 18, y: 16 },
          vibrancy: 'under-window' as const,
          visualEffectState: 'active' as const,
          backgroundColor: '#00000000'
        }
      : process.platform === 'win32'
        ? { backgroundMaterial: 'acrylic' as const }
        : { backgroundColor: '#141414' }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })

  window.once('ready-to-show', () => window?.show())
  watchDevices((state) => {
    if (window && !window.isDestroyed()) window.webContents.send('devices', state)
  })
  window.on('close', (event) => {
    closeMeansQuit = quitting
    if (!hasUnsaved) return
    event.preventDefault()
    quitting = false
    send('request-close')
  })
  window.on('closed', () => {
    stopBuild()
    stopToolTasks()
    stopWatchingDevices()
    window = null
    sketchRoot = null
    hasUnsaved = false
  })
  window.webContents.on('render-process-gone', () => {
    hasUnsaved = false
  })

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event) => event.preventDefault())

  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (!app.isPackaged && devUrl) void window.loadURL(devUrl)
  else void window.loadFile(join(__dirname, '../renderer/index.html'))
}

function buildMenu(): void {
  const command = (
    label: string,
    accelerator: string,
    name: MenuCommand
  ): MenuItemConstructorOptions => ({
    label,
    accelerator,
    click: () => {
      if (window) send(name)
      else createWindow()
    }
  })
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    {
      label: 'File',
      submenu: [
        command('New Sketch…', 'CmdOrCtrl+N', 'new-sketch'),
        command('Open Sketch…', 'CmdOrCtrl+O', 'open-sketch'),
        { type: 'separator' },
        command('Save', 'CmdOrCtrl+S', 'save'),
        command('Close Tab', 'CmdOrCtrl+W', 'close-tab'),
        ...(isMac ? [] : [{ type: 'separator' as const }, { role: 'quit' as const }])
      ]
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        command('Search Files', 'CmdOrCtrl+K', 'search'),
        command('Hide or Show List', 'CmdOrCtrl+B', 'toggle-pane'),
        command('Move Console', 'CmdOrCtrl+Shift+J', 'move-console'),
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' as const }])
      ]
    },
    { label: 'Sketch', submenu: [command('Verify', 'CmdOrCtrl+R', 'verify')] },
    { role: 'windowMenu' }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function assertTrusted(event: IpcMainInvokeEvent | IpcMainEvent): BrowserWindow {
  if (!window || event.senderFrame !== window.webContents.mainFrame) {
    throw new Error('Request refused.')
  }
  return window
}

function openRoot(): string {
  if (!sketchRoot) throw new Error('No sketch is open.')
  return sketchRoot
}

function remember(sketch: Sketch): Sketch {
  stopBuild()
  sketchRoot = sketch.root
  return sketch
}

function registerIpc(): void {
  ipcMain.handle('sketch:current', (event) => {
    assertTrusted(event)
    return sketchRoot ? loadSketch(sketchRoot) : null
  })
  ipcMain.handle('sketch:open', async (event) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(assertTrusted(event), {
      title: 'Open Sketch',
      properties: isMac ? ['openFile', 'openDirectory'] : ['openFile'],
      filters: [{ name: 'Arduino sketch', extensions: ['ino', 'pde'] }]
    })
    return canceled || !filePaths[0] ? null : remember(await loadSketch(filePaths[0]))
  })
  ipcMain.handle('sketch:new', async (event) => {
    const { canceled, filePath } = await dialog.showSaveDialog(assertTrusted(event), {
      title: 'New Sketch',
      buttonLabel: 'Create',
      nameFieldLabel: 'Sketch name:',
      defaultPath: join(app.getPath('documents'), 'MySketch')
    })
    return canceled || !filePath ? null : remember(await createSketch(filePath))
  })
  ipcMain.handle('sketch:branch', (event) => {
    assertTrusted(event)
    return sketchRoot ? gitBranch(sketchRoot) : null
  })
  ipcMain.handle('file:create', (event, path: unknown) => {
    assertTrusted(event)
    return createFile(openRoot(), String(path))
  })
  ipcMain.handle('file:read', (event, path: unknown) => {
    assertTrusted(event)
    return readSketchFile(openRoot(), String(path))
  })
  ipcMain.handle('file:write', (event, path: unknown, content: unknown) => {
    assertTrusted(event)
    if (typeof content !== 'string') throw new Error('Nothing to save.')
    return writeSketchFile(openRoot(), String(path), content)
  })
  const assertNotBuilding = (): void => {
    if (isBuilding()) throw new Error('Wait for the build to finish, or stop it first.')
  }
  const reportTo = (target: BrowserWindow) => (progress: ToolProgress): void => {
    if (!target.isDestroyed()) target.webContents.send('tools:progress', progress)
  }
  const changePackages = async (work: () => Promise<BoardsState>): Promise<BoardsState> => {
    assertNotBuilding()
    const state = await work()
    restartDevices()
    return state
  }
  ipcMain.handle('boards:list', (event) => {
    assertTrusted(event)
    return boardsState()
  })
  ipcMain.handle('boards:refresh', (event) => {
    assertTrusted(event)
    return refreshBoards()
  })
  ipcMain.handle('boards:choose', (event, board: Board) => {
    assertTrusted(event)
    chooseBoard({ name: String(board.name), fqbn: String(board.fqbn) })
  })
  ipcMain.handle('boards:install', (event, id: unknown) => {
    const target = assertTrusted(event)
    return changePackages(() =>
      installPackage(String(id), reportTo(target))
    )
  })
  ipcMain.handle('boards:remove', async (event, id: unknown) => {
    const { response } = await dialog.showMessageBox(assertTrusted(event), {
      type: 'warning',
      message: `Remove ${String(id)}?`,
      detail: 'Sketches for its boards will stop compiling until you install it again.',
      buttons: ['Remove', 'Cancel'],
      defaultId: 1,
      cancelId: 1
    })
    return response === 0 ? changePackages(() => removePackage(String(id))) : null
  })
  ipcMain.handle('boards:add-source', (event, url: unknown) => {
    assertTrusted(event)
    return addSource(String(url))
  })
  ipcMain.handle('boards:remove-source', (event, url: unknown) => {
    assertTrusted(event)
    return removeSource(String(url))
  })
  ipcMain.handle('libraries:list', (event) => {
    assertTrusted(event)
    return librariesState()
  })
  ipcMain.handle('libraries:refresh', (event) => {
    assertTrusted(event)
    return refreshLibraries()
  })
  ipcMain.handle('libraries:search', (event, query: unknown) => {
    assertTrusted(event)
    return searchLibraries(String(query))
  })
  ipcMain.handle('libraries:install', (event, name: unknown) => {
    const target = assertTrusted(event)
    assertNotBuilding()
    return installLibrary(String(name), reportTo(target))
  })
  ipcMain.handle('libraries:import', async (event) => {
    const target = assertTrusted(event)
    assertNotBuilding()
    const { canceled, filePaths } = await dialog.showOpenDialog(target, {
      title: 'Import Library',
      buttonLabel: 'Import',
      message: 'Choose a library ZIP file. Import only libraries you trust.',
      properties: ['openFile'],
      filters: [{ name: 'ZIP file', extensions: ['zip'] }]
    })
    return canceled || !filePaths[0] ? null : importLibrary(filePaths[0], reportTo(target))
  })
  ipcMain.handle('libraries:remove', async (event, name: unknown) => {
    const target = assertTrusted(event)
    assertNotBuilding()
    const { response } = await dialog.showMessageBox(target, {
      type: 'warning',
      message: `Remove ${String(name)}?`,
      detail: 'It will be moved to the Trash. Sketches that use it will stop compiling.',
      buttons: ['Remove', 'Cancel'],
      defaultId: 1,
      cancelId: 1
    })
    return response === 0 ? removeLibrary(String(name)) : null
  })
  ipcMain.on('tools:cancel', (event) => {
    assertTrusted(event)
    cancelToolChange()
  })
  ipcMain.handle('devices:list', (event) => {
    assertTrusted(event)
    return deviceState()
  })
  ipcMain.handle('build:verify', (event) => {
    assertTrusted(event)
    const board = currentBoard()
    if (!board) throw new Error('Choose a board first.')
    if (toolsBusy()) throw new Error('Wait for the install to finish.')
    return verifySketch(openRoot(), board)
  })
  ipcMain.on('build:stop', (event) => {
    assertTrusted(event)
    stopBuild()
  })
  ipcMain.handle('unsaved:ask', async (event, path: unknown): Promise<UnsavedChoice> => {
    const { response } = await dialog.showMessageBox(assertTrusted(event), {
      type: 'warning',
      message: `Save changes to ${String(path)}?`,
      detail: "Your changes will be lost if you don't save them.",
      buttons: ['Save', 'Cancel', "Don't Save"],
      defaultId: 0,
      cancelId: 1
    })
    return (['save', 'cancel', 'discard'] as const)[response] ?? 'cancel'
  })
  ipcMain.on('unsaved:set', (event, value: unknown) => {
    assertTrusted(event)
    hasUnsaved = value === true
  })
  ipcMain.on('window:close', (event) => {
    const target = assertTrusted(event)
    hasUnsaved = false
    if (closeMeansQuit) app.quit()
    else target.close()
  })
}

app.on('before-quit', () => {
  quitting = true
})
process.on('exit', () => {
  stopWatchingDevices()
  stopToolTasks()
  stopBuild()
})
app.on('window-all-closed', () => {
  if (!isMac) app.quit()
})

void app.whenReady().then(async () => {
  nativeTheme.themeSource = 'dark'
  if (!app.isPackaged) app.dock?.setIcon(iconPath())
  registerIpc()
  buildMenu()
  // Development and tests can start with a sketch already open.
  const startSketch = process.env.EMBED_OPEN_SKETCH
  if (!app.isPackaged && startSketch) remember(await loadSketch(startSketch))
  createWindow()
  app.on('activate', () => {
    if (!window) createWindow()
  })
})
