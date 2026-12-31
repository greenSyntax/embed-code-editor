import { contextBridge, ipcRenderer } from 'electron'
import type { DeviceState, EmbedApi, LanguageState, MenuCommand, Problem, SerialState, ToolProgress } from '../shared/api'
import type { PisState } from '../shared/pi'

const api: EmbedApi = {
  platform: process.platform,
  currentSketch: () => ipcRenderer.invoke('sketch:current'),
  openSketch: () => ipcRenderer.invoke('sketch:open'),
  newSketch: (kind) => ipcRenderer.invoke('sketch:new', kind),
  renameSketch: (name) => ipcRenderer.invoke('sketch:rename', name),
  gitBranch: () => ipcRenderer.invoke('sketch:branch'),
  gitState: () => ipcRenderer.invoke('git:state'),
  gitSetUp: (address) => ipcRenderer.invoke('git:set-up', address),
  gitRemote: (address) => ipcRenderer.invoke('git:remote', address),
  gitAuthor: (name, email) => ipcRenderer.invoke('git:author', name, email),
  gitCommit: (message, paths) => ipcRenderer.invoke('git:commit', message, paths),
  gitPush: () => ipcRenderer.invoke('git:push'),
  gitPull: () => ipcRenderer.invoke('git:pull'),
  gitFetch: () => ipcRenderer.invoke('git:fetch'),
  gitCancel: () => ipcRenderer.send('git:cancel'),
  fileMenu: (path) => ipcRenderer.invoke('file:menu', path),
  renameFile: (path, name) => ipcRenderer.invoke('file:rename', path, name),
  deleteFile: (path) => ipcRenderer.invoke('file:delete', path),
  createFile: (folder, name) => ipcRenderer.invoke('file:create', folder, name),
  createFolder: (folder, name) => ipcRenderer.invoke('folder:create', folder, name),
  renameFolder: (path, name) => ipcRenderer.invoke('folder:rename', path, name),
  deleteFolder: (path) => ipcRenderer.invoke('folder:delete', path),
  folderMenu: (path) => ipcRenderer.invoke('folder:menu', path),
  readFile: (path) => ipcRenderer.invoke('file:read', path),
  writeFile: (path, content) => ipcRenderer.invoke('file:write', path, content),
  boards: () => ipcRenderer.invoke('boards:list'),
  refreshBoards: () => ipcRenderer.invoke('boards:refresh'),
  chooseBoard: (board) => ipcRenderer.invoke('boards:choose', board),
  boardOptions: () => ipcRenderer.invoke('boards:options'),
  setBoardOption: (id, value) => ipcRenderer.invoke('boards:set-option', id, value),
  installPackage: (id) => ipcRenderer.invoke('boards:install', id),
  removePackage: (id) => ipcRenderer.invoke('boards:remove', id),
  addBoardSource: (url) => ipcRenderer.invoke('boards:add-source', url),
  removeBoardSource: (url) => ipcRenderer.invoke('boards:remove-source', url),
  libraries: () => ipcRenderer.invoke('libraries:list'),
  refreshLibraries: () => ipcRenderer.invoke('libraries:refresh'),
  searchLibraries: (query) => ipcRenderer.invoke('libraries:search', query),
  installLibrary: (name) => ipcRenderer.invoke('libraries:install', name),
  importLibrary: () => ipcRenderer.invoke('libraries:import'),
  removeLibrary: (name) => ipcRenderer.invoke('libraries:remove', name),
  cancelToolChange: () => ipcRenderer.send('tools:cancel'),
  onToolProgress: (listener) => {
    const handler = (_event: unknown, progress: ToolProgress): void => listener(progress)
    ipcRenderer.on('tools:progress', handler)
    return () => ipcRenderer.removeListener('tools:progress', handler)
  },
  devices: () => ipcRenderer.invoke('devices:list'),
  onDevices: (listener) => {
    const handler = (_event: unknown, state: DeviceState): void => listener(state)
    ipcRenderer.on('devices', handler)
    return () => ipcRenderer.removeListener('devices', handler)
  },
  languageState: () => ipcRenderer.invoke('language:state'),
  onLanguageState: (listener) => {
    const handler = (_event: unknown, state: LanguageState): void => listener(state)
    ipcRenderer.on('language:state', handler)
    return () => ipcRenderer.removeListener('language:state', handler)
  },
  onLanguageProblems: (listener) => {
    const handler = (_event: unknown, path: string, problems: Problem[]): void => listener(path, problems)
    ipcRenderer.on('language:problems', handler)
    return () => ipcRenderer.removeListener('language:problems', handler)
  },
  openInLanguage: (path, text) => ipcRenderer.send('language:open', path, text),
  changeInLanguage: (path, edits) => ipcRenderer.send('language:change', path, edits),
  closeInLanguage: (path) => ipcRenderer.send('language:close', path),
  askLanguage: (question, path, line, character, trigger) =>
    ipcRenderer.invoke('language:ask', question, path, line, character, trigger),
  preferences: () => ipcRenderer.invoke('preferences:get'),
  changePreferences: (change) => ipcRenderer.invoke('preferences:change', change),
  detectBoard: (port) => ipcRenderer.invoke('devices:detect', port),
  packagesSize: () => ipcRenderer.invoke('storage:packages'),
  downloadsSize: () => ipcRenderer.invoke('storage:downloads'),
  clearDownloads: () => ipcRenderer.invoke('storage:clear'),
  verify: () => ipcRenderer.invoke('build:verify'),
  upload: (port) => ipcRenderer.invoke('build:upload', port),
  flush: (port) => ipcRenderer.invoke('build:flush', port),
  onUploading: (listener) => {
    const handler = (): void => listener()
    ipcRenderer.on('build:uploading', handler)
    return () => ipcRenderer.removeListener('build:uploading', handler)
  },
  openTerminal: (cols, rows) => ipcRenderer.invoke('terminal:open', cols, rows),
  writeTerminal: (text) => ipcRenderer.send('terminal:write', text),
  resizeTerminal: (cols, rows) => ipcRenderer.send('terminal:resize', cols, rows),
  closeTerminal: () => ipcRenderer.invoke('terminal:close'),
  onTerminalText: (listener) => {
    const handler = (_event: unknown, text: string): void => listener(text)
    ipcRenderer.on('terminal:text', handler)
    return () => ipcRenderer.removeListener('terminal:text', handler)
  },
  onTerminalEnd: (listener) => {
    const handler = (): void => listener()
    ipcRenderer.on('terminal:end', handler)
    return () => ipcRenderer.removeListener('terminal:end', handler)
  },
  pis: () => ipcRenderer.invoke('pi:list'),
  onPis: (listener) => {
    const handler = (_event: unknown, state: PisState): void => listener(state)
    ipcRenderer.on('pi:state', handler)
    return () => ipcRenderer.removeListener('pi:state', handler)
  },
  addPi: (host, user, password) => ipcRenderer.invoke('pi:add', host, user, password),
  choosePi: (id) => ipcRenderer.invoke('pi:choose', id),
  removePi: (id) => ipcRenderer.invoke('pi:remove', id),
  piFiles: (id, folder) => ipcRenderer.invoke('pi:files', id, folder),
  readPiFile: (id, path) => ipcRenderer.invoke('pi:read', id, path),
  writePiFile: (id, path, text) => ipcRenderer.invoke('pi:write', id, path, text),
  createPiFile: (id, folder, name, kind) => ipcRenderer.invoke('pi:create', id, folder, name, kind),
  renamePiFile: (id, path, name) => ipcRenderer.invoke('pi:rename', id, path, name),
  deletePiFile: (id, path) => ipcRenderer.invoke('pi:delete', id, path),
  piMenu: (path, folder) => ipcRenderer.invoke('pi:menu', path, folder),
  runOnPi: () => ipcRenderer.invoke('pi:run'),
  onProgramStarted: (listener) => {
    const handler = (): void => listener()
    ipcRenderer.on('pi:started', handler)
    return () => ipcRenderer.removeListener('pi:started', handler)
  },
  onProgramText: (listener) => {
    const handler = (_event: unknown, text: string): void => listener(text)
    ipcRenderer.on('pi:text', handler)
    return () => ipcRenderer.removeListener('pi:text', handler)
  },
  stopBuild: () => ipcRenderer.send('build:stop'),
  serialState: () => ipcRenderer.invoke('serial:state'),
  onSerialState: (listener) => {
    const handler = (_event: unknown, state: SerialState): void => listener(state)
    ipcRenderer.on('serial:state', handler)
    return () => ipcRenderer.removeListener('serial:state', handler)
  },
  onSerialText: (listener) => {
    const handler = (_event: unknown, text: string): void => listener(text)
    ipcRenderer.on('serial:text', handler)
    return () => ipcRenderer.removeListener('serial:text', handler)
  },
  openSerial: (port, baud) => ipcRenderer.invoke('serial:open', port, baud),
  closeSerial: () => ipcRenderer.invoke('serial:close'),
  sendSerial: (text) => ipcRenderer.invoke('serial:send', text),
  saveSerialLog: (text) => ipcRenderer.invoke('serial:save', text),
  copyText: (text) => ipcRenderer.invoke('clipboard:copy', text),
  setUnsaved: (value) => ipcRenderer.send('unsaved:set', value),
  askUnsaved: (path) => ipcRenderer.invoke('unsaved:ask', path),
  closeWindow: () => ipcRenderer.send('window:close'),
  onMenu: (listener) => {
    const handler = (_event: unknown, command: MenuCommand): void => listener(command)
    ipcRenderer.on('menu', handler)
    return () => ipcRenderer.removeListener('menu', handler)
  }
}

contextBridge.exposeInMainWorld('embed', api)

// Only the styles need this, so it goes straight onto the page.
ipcRenderer.on('full-screen', (_event, value: boolean) => {
  document.documentElement.dataset.fullscreen = String(value)
})
