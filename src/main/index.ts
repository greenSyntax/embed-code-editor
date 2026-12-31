import { writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, shell } from 'electron'
import type { IpcMainEvent, IpcMainInvokeEvent, MenuItemConstructorOptions } from 'electron'
import { CONTACT_EMAIL } from '../shared/api'
import type { Board, BoardOption, BoardsState, BuildResult, FileAction, FolderAction, LanguageEdit, LanguageQuestion, LibrariesState, MenuCommand, Sketch, SketchKind, ToolProgress, UnsavedChoice } from '../shared/api'
import {
  addSource, boardOptions, boardsState, boardToErase, chooseBoard, installPackage, refreshBoards,
  removePackage, removeSource, setBoardOption, targetBoard
} from './boards'
import { emptySketch, uploadSketch, verifySketch } from './build'
import { createPiFile, deletePiFile, keepPi, listPiFiles, readPiFile, renamePiFile, writePiFile } from './piFiles'
import { checkPython } from './python'
import { isBuilding, oneAtATime, stopBuild } from './runner'
import { cancelToolChange, stopToolTasks, toolsBusy } from './cli'
import { commitGit, fetchGit, gitState, pullGit, pushGit, setGitAuthor, setGitRemote, setUpGit, stopGit } from './git'
import { detectBoard, learnFrom, wrongBoard } from './detect'
import { deviceState, restartDevices, stopWatchingDevices, watchDevices } from './devices'
import {
  askLanguage, changeInLanguage, cleanLanguage, closeInLanguage, languageState, onLanguageProblems, onLanguageState, openInLanguage,
  startLanguage, stopLanguage
} from './language'
import {
  importLibrary, installLibrary, librariesState, refreshLibraries, removeLibrary, searchLibraries
} from './libraries'
import {
  closeSerial, onSerial, openSerial, releasePort, reservePort, sendSerial, serialDevicesChanged, serialState
} from './serial'
import { canDelete, canDeleteFolder, createFile, createFolder, createSketch, deleteFile, deleteFolder, gitBranch, loadSketch, readSketchFile, renameFile, renameFolder, renameSketch, writeSketchFile } from './sketch'
import type { PisState } from '../shared/pi'
import { addPi, choosePi, onPiState, pisState, removePi, runOnPi } from './pi'
import { changePreferences, preferences } from './settings'
import { closeTerminal, onTerminal, openTerminal, resizeTerminal, writeTerminal } from './terminal'
import { clearDownloads, downloadsSize, packagesSize } from './storage'

const isMac = process.platform === 'darwin'

let window: BrowserWindow | null = null
let sketchRoot: string | null = null
let sketchKind: SketchKind = 'arduino'
let hasUnsaved = false
let quitting = false
let closeMeansQuit = false

/** Used in development. Released apps get their icon from the installer build. */
const iconPath = (): string => join(app.getAppPath(), 'build', 'icon.png')

const send = (command: MenuCommand): void => window?.webContents.send('menu', command)

/** Shown behind the page where the system has no frosted glass. The same as --bg in styles.css. */
const plainBackground = (): string => (nativeTheme.shouldUseDarkColors ? '#141414' : '#ffffff')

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
        : { backgroundColor: plainBackground() }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })

  window.once('ready-to-show', () => window?.show())
  // macOS hides the window buttons in full screen, so the page can use their space.
  // The full-screen events come after the animation, so resizing is checked too.
  let fullScreen = false
  const sendFullScreen = (): void => window?.webContents.send('full-screen', fullScreen)
  const checkFullScreen = (): void => {
    const now = window?.isFullScreen() ?? false
    if (now === fullScreen) return
    fullScreen = now
    sendFullScreen()
  }
  window.on('resize', checkFullScreen)
  window.on('enter-full-screen', checkFullScreen)
  window.on('leave-full-screen', checkFullScreen)
  window.webContents.on('dom-ready', sendFullScreen)
  watchDevices((state) => {
    if (window && !window.isDestroyed()) window.webContents.send('devices', state)
    serialDevicesChanged()
  })
  onSerial(
    (state) => {
      if (window && !window.isDestroyed()) window.webContents.send('serial:state', state)
    },
    (text) => {
      if (window && !window.isDestroyed()) window.webContents.send('serial:text', text)
    }
  )
  onTerminal(
    (text) => {
      if (window && !window.isDestroyed()) window.webContents.send('terminal:text', text)
    },
    () => {
      if (window && !window.isDestroyed()) window.webContents.send('terminal:end')
    }
  )
  onPiState(() => {
    if (window && !window.isDestroyed()) window.webContents.send('pi:state', pisState())
  })
  keepPi(pisState().chosen)
  onLanguageState((state) => {
    if (window && !window.isDestroyed()) window.webContents.send('language:state', state)
  })
  onLanguageProblems((path, problems) => {
    if (window && !window.isDestroyed()) window.webContents.send('language:problems', path, problems)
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
    stopGit()
    stopToolTasks()
    stopWatchingDevices()
    stopLanguage()
    closeTerminal()
    keepPi(null)
    void closeSerial()
    window = null
    sketchRoot = null
    hasUnsaved = false
  })
  window.webContents.on('render-process-gone', () => {
    hasUnsaved = false
  })

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url === `mailto:${CONTACT_EMAIL}`) void shell.openExternal(url)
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
  const openSettings = command('Settings', 'CmdOrCtrl+,', 'settings')
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{
      role: 'appMenu' as const,
      submenu: [
        { role: 'about' as const },
        { type: 'separator' as const },
        openSettings,
        { type: 'separator' as const },
        { role: 'services' as const },
        { type: 'separator' as const },
        { role: 'hide' as const },
        { role: 'hideOthers' as const },
        { role: 'unhide' as const },
        { type: 'separator' as const },
        { role: 'quit' as const }
      ]
    }] : []),
    {
      label: 'File',
      submenu: [
        command('New Sketch', 'CmdOrCtrl+N', 'new-sketch'),
        command('New Python Project', 'CmdOrCtrl+Shift+N', 'new-python'),
        command('Open Sketch', 'CmdOrCtrl+O', 'open-sketch'),
        { type: 'separator' },
        command('Save', 'CmdOrCtrl+S', 'save'),
        command('Close Tab', 'CmdOrCtrl+W', 'close-tab'),
        ...(isMac ? [] : [{ type: 'separator' as const }, openSettings, { type: 'separator' as const }, { role: 'quit' as const }])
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
    { label: 'Sketch', submenu: [command('Run', 'CmdOrCtrl+Shift+R', 'run'), command('Verify', 'CmdOrCtrl+R', 'verify'), command('Upload', 'CmdOrCtrl+U', 'upload'), command('Serial Monitor', 'CmdOrCtrl+Shift+M', 'serial'), command('Terminal', 'Ctrl+`', 'terminal')] },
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

const needsLanguage = (): boolean => preferences().suggestions || preferences().liveErrors

/** The language server reads boards, libraries and new files only when it starts. */
const restartLanguage = (): void => void startLanguage(needsLanguage() ? sketchRoot : null, targetBoard(), sketchKind)

function remember(sketch: Sketch): Sketch {
  stopBuild()
  sketchRoot = sketch.root
  sketchKind = sketch.kind
  restartLanguage()
  return sketch
}

/** Shows a menu at the pointer and gives the choice, or null. */
const showMenu = <T>(window: BrowserWindow, items: (choose: (choice: T) => () => void) => Electron.MenuItemConstructorOptions[]): Promise<T | null> =>
  new Promise((resolve) => {
    // Closing can be reported just before the click.
    Menu.buildFromTemplate(items((choice) => () => resolve(choice))).popup({ window, callback: () => setTimeout(() => resolve(null), 300) })
  })

function registerIpc(): void {
  ipcMain.handle('sketch:current', (event) => {
    assertTrusted(event)
    // The page asks when it loads. After a reload, the server still has the old page's files open.
    if (sketchRoot && languageState().status === 'ready') restartLanguage()
    return sketchRoot ? loadSketch(sketchRoot) : null
  })
  ipcMain.handle('sketch:open', async (event) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(assertTrusted(event), {
      title: 'Open Sketch',
      properties: isMac ? ['openFile', 'openDirectory'] : ['openFile'],
      filters: [{ name: 'Arduino sketch or Python program', extensions: ['ino', 'pde', 'py'] }]
    })
    return canceled || !filePaths[0] ? null : remember(await loadSketch(filePaths[0]))
  })
  ipcMain.handle('sketch:new', async (event, wanted: unknown) => {
    const kind = wanted === 'python' ? 'python' : 'arduino'
    const { canceled, filePath } = await dialog.showSaveDialog(assertTrusted(event), {
      title: kind === 'python' ? 'New Python Project' : 'New Sketch',
      buttonLabel: 'Create',
      nameFieldLabel: kind === 'python' ? 'Project name:' : 'Sketch name:',
      defaultPath: join(app.getPath('documents'), kind === 'python' ? 'MyProject' : 'MySketch')
    })
    return canceled || !filePath ? null : remember(await createSketch(filePath, kind))
  })
  /** Runs a change to the sketch's files. They can't be moved on Windows while the language server has them open. */
  const changeFiles = async (change: (root: string) => Promise<Sketch>): Promise<Sketch> => {
    if (isBuilding()) throw new Error('Stop what is running first, or wait for it to finish.')
    const root = openRoot()
    stopLanguage()
    try {
      return remember(await change(root))
    } catch (error) {
      restartLanguage()
      throw error
    }
  }
  ipcMain.handle('sketch:rename', (event, name: unknown) => {
    assertTrusted(event)
    return changeFiles((root) => renameSketch(root, String(name)))
  })
  ipcMain.handle('file:rename', (event, path: unknown, name: unknown) => {
    assertTrusted(event)
    return changeFiles((root) => renameFile(root, String(path), String(name)))
  })
  ipcMain.handle('file:delete', (event, path: unknown) => {
    assertTrusted(event)
    return changeFiles((root) => deleteFile(root, String(path), (file) => shell.trashItem(file)))
  })
  ipcMain.handle('file:menu', async (event, path: unknown): Promise<FileAction | null> => {
    const target = assertTrusted(event)
    const enabled = await canDelete(openRoot(), String(path))
    return showMenu<FileAction>(target, (choose) => [
      { label: 'Rename', click: choose('rename') },
      { type: 'separator' },
      { label: 'Delete', enabled, toolTip: enabled ? '' : 'The sketch needs this file.', click: choose('delete') }
    ])
  })
  ipcMain.handle('sketch:branch', (event) => {
    assertTrusted(event)
    return sketchRoot ? gitBranch(sketchRoot) : null
  })
  ipcMain.handle('git:state', (event) => {
    assertTrusted(event)
    return gitState(openRoot())
  })
  ipcMain.handle('git:set-up', (event, address: unknown) => {
    assertTrusted(event)
    return setUpGit(openRoot(), String(address))
  })
  ipcMain.handle('git:remote', (event, address: unknown) => {
    assertTrusted(event)
    return setGitRemote(openRoot(), String(address))
  })
  ipcMain.handle('git:author', (event, name: unknown, email: unknown) => {
    assertTrusted(event)
    return setGitAuthor(openRoot(), String(name), String(email))
  })
  ipcMain.handle('git:commit', (event, message: unknown, paths: unknown) => {
    const target = assertTrusted(event)
    if (!Array.isArray(paths)) throw new Error('Choose the files to commit.')
    return commitGit(openRoot(), String(message), paths.map(String), async ({ secret, large }) => {
      const list = (files: string[]): string => files.slice(0, 8).join('\n') + (files.length > 8 ? `\nand ${files.length - 8} more` : '')
      const { response } = await dialog.showMessageBox(target, {
        type: 'warning',
        message: secret.length ? 'These files may hold passwords or keys' : 'These files are too large for GitHub',
        detail: [
          secret.length && `${list(secret)}\n\nOnce pushed, anyone who can open the repository can read them.`,
          large.length && `${list(large)}\n\nGitHub refuses files over 100 MB.`
        ].filter(Boolean).join('\n\n'),
        buttons: ['Commit Anyway', 'Cancel'],
        defaultId: 1,
        cancelId: 1
      })
      return response === 0
    })
  })
  ipcMain.handle('git:push', (event) => {
    assertTrusted(event)
    return pushGit(openRoot())
  })
  ipcMain.handle('git:pull', async (event) => {
    assertTrusted(event)
    const root = openRoot()
    const git = await pullGit(root)
    const sketch = await loadSketch(root)
    if (sketchRoot === root) {
      sketchKind = sketch.kind
      restartLanguage()
    }
    return { git, sketch }
  })
  ipcMain.handle('git:fetch', (event) => {
    assertTrusted(event)
    return fetchGit(openRoot())
  })
  ipcMain.on('git:cancel', (event) => {
    assertTrusted(event)
    stopGit()
  })
  ipcMain.handle('file:create', async (event, folder: unknown, name: unknown) => {
    assertTrusted(event)
    const sketch = await createFile(openRoot(), String(folder), String(name))
    sketchKind = sketch.kind
    restartLanguage()
    return sketch
  })
  ipcMain.handle('folder:create', (event, folder: unknown, name: unknown) => {
    assertTrusted(event)
    return createFolder(openRoot(), String(folder), String(name))
  })
  ipcMain.handle('folder:rename', (event, path: unknown, name: unknown) => {
    assertTrusted(event)
    return changeFiles((root) => renameFolder(root, String(path), String(name)))
  })
  ipcMain.handle('folder:delete', (event, path: unknown) => {
    assertTrusted(event)
    return changeFiles((root) => deleteFolder(root, String(path), (folder) => shell.trashItem(folder)))
  })
  ipcMain.handle('folder:menu', async (event, path: unknown): Promise<FolderAction | null> => {
    const target = assertTrusted(event)
    const folder = String(path)
    const enabled = await canDeleteFolder(openRoot(), folder)
    return showMenu<FolderAction>(target, (choose) => [
      { label: 'New File', click: choose('file') },
      { label: 'New Folder', click: choose('folder') },
      ...(folder === '' ? [] : [
        { type: 'separator' as const },
        { label: 'Rename', click: choose('rename') },
        { label: 'Delete', enabled, toolTip: enabled ? '' : 'The sketch needs this folder.', click: choose('delete') }
      ])
    ])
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
    if (isBuilding()) throw new Error('Stop what is running first, or wait for it to finish.')
  }
  const reportTo = (target: BrowserWindow) => (progress: ToolProgress): void => {
    if (!target.isDestroyed()) target.webContents.send('tools:progress', progress)
  }
  const changePackages = async (work: () => Promise<BoardsState>): Promise<BoardsState> => {
    assertNotBuilding()
    const state = await work()
    restartDevices()
    restartLanguage()
    return state
  }
  const changeLibraries = async (work: () => Promise<LibrariesState>): Promise<LibrariesState> => {
    const state = await work()
    restartLanguage()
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
    restartLanguage()
  })
  ipcMain.handle('boards:options', (event) => {
    assertTrusted(event)
    return boardOptions()
  })
  ipcMain.handle('boards:set-option', async (event, id: unknown, value: unknown): Promise<BoardOption[]> => {
    assertTrusted(event)
    const options = await setBoardOption(String(id), String(value))
    restartLanguage()
    return options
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
    return changeLibraries(() => installLibrary(String(name), reportTo(target)))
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
    return canceled || !filePaths[0] ? null : changeLibraries(() => importLibrary(filePaths[0]!, reportTo(target)))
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
    return response === 0 ? changeLibraries(() => removeLibrary(String(name))) : null
  })
  ipcMain.on('tools:cancel', (event) => {
    assertTrusted(event)
    cancelToolChange()
  })
  ipcMain.handle('devices:list', (event) => {
    assertTrusted(event)
    return deviceState()
  })
  ipcMain.handle('language:state', (event) => {
    assertTrusted(event)
    return languageState()
  })
  ipcMain.on('language:open', (event, path: unknown, text: unknown) => {
    assertTrusted(event)
    openInLanguage(String(path), String(text))
  })
  ipcMain.on('language:change', (event, path: unknown, edits: LanguageEdit[]) => {
    assertTrusted(event)
    changeInLanguage(String(path), edits)
  })
  ipcMain.on('language:close', (event, path: unknown) => {
    assertTrusted(event)
    closeInLanguage(String(path))
  })
  ipcMain.handle(
    'language:ask',
    (event, question: LanguageQuestion, path: unknown, line: unknown, character: unknown, trigger: unknown) => {
      assertTrusted(event)
      return askLanguage(question, String(path), Number(line), Number(character), trigger ? String(trigger) : undefined)
    }
  )
  const boardForBuild = (board = targetBoard()): Board => {
    if (sketchKind === 'python') throw new Error('This is a Python project. Press Run to start it on your Raspberry Pi.')
    if (!board) throw new Error('Choose a board first.')
    if (toolsBusy()) throw new Error('Wait for the install to finish.')
    return board
  }
  ipcMain.handle('preferences:get', (event) => {
    assertTrusted(event)
    return preferences()
  })
  ipcMain.handle('preferences:change', (event, change: unknown) => {
    assertTrusted(event)
    const before = needsLanguage()
    const next = changePreferences(change)
    // This also sets the page's light or dark mode.
    nativeTheme.themeSource = next.theme
    if (needsLanguage() !== before) restartLanguage()
    return next
  })
  ipcMain.handle('devices:detect', async (event, wanted: unknown) => {
    assertTrusted(event)
    const port = String(wanted)
    let reserved = false
    try {
      return await detectBoard(port, () => {
        reserved = true
        return reservePort(port)
      })
    } finally {
      // Not when it never had its turn: the port may belong to an upload.
      if (reserved) releasePort(port)
    }
  })
  ipcMain.handle('storage:packages', (event) => {
    assertTrusted(event)
    return packagesSize()
  })
  ipcMain.handle('storage:downloads', (event) => {
    assertTrusted(event)
    return downloadsSize()
  })
  ipcMain.handle('storage:clear', (event) => {
    assertTrusted(event)
    return clearDownloads()
  })
  ipcMain.handle('build:verify', (event) => {
    assertTrusted(event)
    const root = openRoot()
    if (sketchKind === 'python') return oneAtATime(async () => checkPython(root, (await loadSketch(root)).files))
    return verifySketch(root, boardForBuild())
  })
  /** Sends a sketch to a board, while the Serial Monitor lets go of the port. */
  const sendTo = async (target: BrowserWindow, wanted: unknown, sketch: string, board = targetBoard()): Promise<BuildResult> => {
    const port = String(wanted)
    // Only ports found on this computer reach the command line.
    if (!deviceState().devices.some((device) => device.connected && device.address === port)) {
      throw new Error('That device is no longer connected.')
    }
    let after = port
    let reserved = false
    try {
      const reserve = async (): Promise<void> => {
        reserved = true
        await reservePort(port)
      }
      const chosen = boardForBuild(board)
      const result = await uploadSketch(sketch, chosen, port, async () => {
        await reserve()
        return wrongBoard(port, chosen)
      }, async () => {
        await reserve()
        if (!target.isDestroyed()) target.webContents.send('build:uploading')
      })
      const wrong = result.upload && await learnFrom(port, `${result.upload.output}`)
      if (wrong && result.upload?.status === 'failed') return { ...result, wrongBoard: wrong }
      after = result.upload?.port ?? port
      return result
    } finally {
      if (reserved) releasePort(after)
    }
  }
  ipcMain.handle('build:upload', async (event, port: unknown) => sendTo(assertTrusted(event), port, openRoot()))
  ipcMain.handle('build:flush', async (event, port: unknown) => {
    const target = assertTrusted(event)
    return { ...(await sendTo(target, port, await emptySketch(), await boardToErase())), flushed: true }
  })
  ipcMain.handle('serial:state', (event) => {
    assertTrusted(event)
    return serialState()
  })
  ipcMain.handle('serial:open', (event, port: unknown, baud: unknown) => {
    assertTrusted(event)
    return openSerial(String(port), Number(baud))
  })
  ipcMain.handle('serial:close', (event) => {
    assertTrusted(event)
    return closeSerial()
  })
  ipcMain.handle('serial:send', (event, text: unknown) => {
    assertTrusted(event)
    sendSerial(String(text))
  })
  ipcMain.handle('serial:save', async (event, text: unknown) => {
    const name = sketchRoot ? `${basename(sketchRoot)}-serial.txt` : 'serial.txt'
    const { canceled, filePath } = await dialog.showSaveDialog(assertTrusted(event), {
      title: 'Save Log',
      defaultPath: join(app.getPath('documents'), name)
    })
    if (canceled || !filePath) return false
    await writeFile(filePath, String(text), 'utf8')
    return true
  })
  ipcMain.handle('clipboard:copy', (event, text: unknown) => {
    assertTrusted(event)
    clipboard.writeText(String(text))
  })
  ipcMain.handle('terminal:open', (event, cols: unknown, rows: unknown) => {
    assertTrusted(event)
    return openTerminal(sketchRoot, Number(cols), Number(rows))
  })
  ipcMain.on('terminal:write', (event, text: unknown) => {
    assertTrusted(event)
    writeTerminal(String(text))
  })
  ipcMain.on('terminal:resize', (event, cols: unknown, rows: unknown) => {
    assertTrusted(event)
    resizeTerminal(Number(cols), Number(rows))
  })
  ipcMain.handle('terminal:close', (event) => {
    assertTrusted(event)
    closeTerminal()
  })
  ipcMain.handle('pi:list', (event) => {
    assertTrusted(event)
    return pisState()
  })
  const keepChosen = async (change: PisState | Promise<PisState>): Promise<PisState> => {
    keepPi((await change).chosen)
    return pisState()
  }
  ipcMain.handle('pi:add', (event, host: unknown, user: unknown, password: unknown) => {
    assertTrusted(event)
    return keepChosen(addPi(String(host), String(user), String(password)))
  })
  ipcMain.handle('pi:choose', (event, id: unknown) => {
    assertTrusted(event)
    return keepChosen(choosePi(String(id)))
  })
  ipcMain.handle('pi:remove', (event, id: unknown) => {
    assertTrusted(event)
    return keepChosen(removePi(String(id)))
  })
  ipcMain.handle('pi:files', (event, id: unknown, folder: unknown) => {
    assertTrusted(event)
    return listPiFiles(String(id), String(folder))
  })
  ipcMain.handle('pi:read', (event, id: unknown, path: unknown) => {
    assertTrusted(event)
    return readPiFile(String(id), String(path))
  })
  ipcMain.handle('pi:write', (event, id: unknown, path: unknown, text: unknown) => {
    assertTrusted(event)
    if (typeof text !== 'string') throw new Error('Nothing to save.')
    return writePiFile(String(id), String(path), text)
  })
  ipcMain.handle('pi:create', (event, id: unknown, folder: unknown, name: unknown, kind: unknown) => {
    assertTrusted(event)
    return createPiFile(String(id), String(folder), String(name), kind === 'folder' ? 'folder' : 'file')
  })
  ipcMain.handle('pi:rename', (event, id: unknown, path: unknown, name: unknown) => {
    assertTrusted(event)
    return renamePiFile(String(id), String(path), String(name))
  })
  ipcMain.handle('pi:delete', async (event, id: unknown, path: unknown): Promise<boolean> => {
    const { response } = await dialog.showMessageBox(assertTrusted(event), {
      type: 'warning',
      message: `Delete ${String(path)} from the Raspberry Pi?`,
      detail: "This can't be undone.",
      buttons: ['Delete', 'Cancel'],
      defaultId: 1,
      cancelId: 1
    })
    if (response !== 0) return false
    await deletePiFile(String(id), String(path))
    return true
  })
  ipcMain.handle('pi:menu', (event, path: unknown, folder: unknown): Promise<FolderAction | null> =>
    showMenu<FolderAction>(assertTrusted(event), (choose) => [
      ...(folder === true ? [{ label: 'New File', click: choose('file') }, { label: 'New Folder', click: choose('folder') }] : []),
      ...(folder === true && path !== '' ? [{ type: 'separator' as const }] : []),
      ...(path !== '' ? [{ label: 'Rename', click: choose('rename') }, { label: 'Delete', click: choose('delete') }] : [])
    ]))
  ipcMain.handle('pi:run', (event) => {
    const target = assertTrusted(event)
    const send = (channel: string, text?: string): void => {
      if (!target.isDestroyed()) target.webContents.send(channel, text)
    }
    return runOnPi(openRoot(), () => send('pi:started'), (text) => send('pi:text', text))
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
  closeTerminal()
  void closeSerial()
  stopLanguage()
  stopWatchingDevices()
  stopToolTasks()
  stopBuild()
  stopGit()
})
app.on('window-all-closed', () => {
  if (!isMac) app.quit()
})

void app.whenReady().then(async () => {
  nativeTheme.themeSource = preferences().theme
  // Elsewhere the window has no color of its own.
  if (process.platform === 'linux') nativeTheme.on('updated', () => window?.setBackgroundColor(plainBackground()))
  if (!app.isPackaged) app.dock?.setIcon(iconPath())
  cleanLanguage()
  registerIpc()
  buildMenu()
  // Development and tests can start with a sketch already open.
  const startSketch = process.env.EMBED_OPEN_SKETCH
  if (!app.isPackaged && startSketch) {
    // It may have been renamed or moved since.
    await loadSketch(startSketch).then(remember, (error) => console.error(error))
  }
  createWindow()
  app.on('activate', () => {
    if (!window) createWindow()
  })
})
