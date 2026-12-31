import type { GitState } from './git'
import type { PiFile, PisState } from './pi'
import type { Preferences } from './preferences'

/** Arduino sketches run on boards. Python projects run on a Raspberry Pi. */
export type SketchKind = 'arduino' | 'python'

export interface Sketch {
  name: string
  root: string
  kind: SketchKind
  /** Paths relative to root, using forward slashes. The main file comes first. */
  files: string[]
  /** Every folder in the sketch, the empty ones too. */
  folders: string[]
}

export interface Board {
  name: string
  fqbn: string
}

/** Used until the person chooses a board. */
export const DEFAULT_BOARD: Board = { name: 'Arduino Uno', fqbn: 'arduino:avr:uno' }

export const CONTACT_EMAIL = 'greensyntax@zohomail.in'
export const PROJECT_PAGE = 'https://github.com/greenSyntax/embed-code-editor'

/** A setting of the chosen board, such as its flash size. */
export interface BoardOption {
  id: string
  label: string
  value: string
  values: { value: string; label: string }[]
}
export interface BoardPackage {
  id: string
  name: string
  maintainer: string
  /** Installed version, or null. */
  installed: string | null
  latest: string
  /** Approximate download size, when it isn't installed and the size is known. */
  downloadBytes: number | null
  featured: boolean
  /** Names listed by the package, for search before it is installed. */
  boardNames: string[]
  /** Boards that can be chosen. Empty until the package is installed. */
  boards: Board[]
}

export interface BoardsState {
  board: Board | null
  packages: BoardPackage[]
  /** Package addresses added by the person. */
  sources: string[]
  needsRefresh: boolean
}

export interface ToolProgress {
  text: string
  percent: number | null
}

export interface InstalledLibrary {
  name: string
  version: string
  author: string
  sentence: string
  /** Headers to include in a sketch. */
  includes: string[]
  /** Newer version in the catalog, or null. */
  update: string | null
}

export interface CatalogLibrary {
  name: string
  version: string
  author: string
  sentence: string
  size: number
  /** Other libraries that are installed with it. */
  dependencies: string[]
}

export interface LibrariesState {
  installed: InstalledLibrary[]
  /** Number of libraries that can be searched. */
  catalogSize: number
  needsRefresh: boolean
}

export interface Device {
  /** The port, such as COM3 or /dev/cu.usbserial-0001. */
  address: string
  name: string
  /** False for ports built into the computer, such as Bluetooth. */
  usb: boolean
  /** True when it is, or could well be, a board. Only these are chosen for uploads automatically. */
  likelyBoard: boolean
  usbId: string | null
  serialNumber: string | null
  /** True for a Pico waiting for its first sketch. It appears as a USB drive, with no serial port. */
  drive: boolean
  connected: boolean
  /** True when the name is the board's, not only its USB chip's. */
  known: boolean
  /** The board, when its USB ID belongs to only one. */
  board: Board | null
}
/** What a connected board turned out to be. */
export interface DetectedBoard {
  name: string
  /** A board to choose for it, or null if its package isn't installed. */
  board: Board | null
}

export interface DeviceState {
  devices: Device[]
  error: string | null
}

export interface Problem {
  /** Path inside the sketch, or null when the problem is in a library or core file. */
  path: string | null
  file: string
  line: number
  column: number
  /** Where the underline ends, if it covers more than one word. */
  endColumn?: number
  severity: 'error' | 'warning'
  message: string
  hint: string | null
  /** The header that no installed library provides, if that is the problem. */
  missingHeader: string | null
}

export interface MemoryUse {
  used: number
  max: number
}

export interface BuildResult {
  status: 'ok' | 'failed' | 'stopped'
  output: string
  problems: Problem[]
  flash: MemoryUse | null
  ram: MemoryUse | null
  /** How sending it to the board went, or null if that wasn't asked for or the build failed. */
  upload: UploadResult | null
  /** True when this was an empty program, sent to clear the board. */
  flushed?: boolean
  /** What is really connected, when that isn't the chosen board. */
  wrongBoard?: DetectedBoard
  /** True when this was a program on a Raspberry Pi. */
  program?: boolean
}

export interface UploadResult {
  status: 'ok' | 'failed' | 'stopped'
  output: string
  /** What to try next, when the failure is a familiar one. */
  hint: string | null
  /** Where the board is now. Some boards change port when they restart. */
  port: string
}

/** Serial speeds that Arduino's monitor tool offers. */
export const BAUD_RATES = [
  300, 600, 750, 1200, 2400, 4800, 9600, 19200, 31250, 38400, 57600, 74880, 115200,
  230400, 250000, 460800, 500000, 921600, 1000000, 2000000
]

export interface SerialState {
  /** Waiting means it will connect by itself, once the board is back or an upload is done. */
  status: 'off' | 'connecting' | 'connected' | 'waiting'
  port: string | null
  baud: number | null
  /** Why it stopped, if it wasn't asked to. */
  error: string | null
}

export interface LanguageState {
  status: 'off' | 'starting' | 'ready'
  /** Why it is off, when there is something the person can do about it. */
  reason: string | null
}

export type LanguageQuestion = 'completion' | 'signature' | 'hover'

/** A change to a file. Lines and characters start at 0. */
export interface LanguageEdit {
  range: { start: { line: number; character: number }; end: { line: number; character: number } }
  text: string
}

export type MenuCommand =
  | 'new-sketch'
  | 'new-python'
  | 'open-sketch'
  | 'save'
  | 'close-tab'
  | 'settings'
  | 'search'
  | 'verify'
  | 'upload'
  | 'run'
  | 'serial'
  | 'terminal'
  | 'move-console'
  | 'toggle-pane'
  | 'request-close'

export type FileAction = 'rename' | 'delete'
export type NewItem = 'file' | 'folder'
export type FolderAction = NewItem | FileAction
export type UnsavedChoice = 'save' | 'discard' | 'cancel'

export interface EmbedApi {
  platform: string
  /** The sketch already open in this window, if any. */
  currentSketch(): Promise<Sketch | null>
  openSketch(): Promise<Sketch | null>
  newSketch(kind: SketchKind): Promise<Sketch | null>
  /** Renames the open sketch's folder and its main file. */
  renameSketch(name: string): Promise<Sketch>
  /** The open sketch's Git branch, or null. */
  gitBranch(): Promise<string | null>
  /** The open sketch's files that Git sees as changed, and what can be pushed or pulled. */
  gitState(): Promise<GitState>
  /** Starts using Git in the sketch's folder. The address may be empty. */
  gitSetUp(address: string): Promise<GitState>
  gitRemote(address: string): Promise<GitState>
  gitAuthor(name: string, email: string): Promise<GitState>
  /** Gives null if the person decides against it when asked about risky files. */
  gitCommit(message: string, paths: string[]): Promise<GitState | null>
  gitPush(): Promise<GitState>
  /** Gives the sketch too, because its files may have changed. */
  gitPull(): Promise<{ git: GitState; sketch: Sketch }>
  gitFetch(): Promise<GitState>
  gitCancel(): void
  /** Folders are named by their path in the sketch. An empty path is the sketch itself. */
  createFile(folder: string, name: string): Promise<Sketch>
  createFolder(folder: string, name: string): Promise<Sketch>
  renameFolder(path: string, name: string): Promise<Sketch>
  /** Moves a folder and everything in it to the Trash. */
  deleteFolder(path: string): Promise<Sketch>
  /** Shows the menu for a folder, or for the sketch, and gives the choice, or null. */
  folderMenu(path: string): Promise<FolderAction | null>
  /** Shows the right-click menu for a file and gives the choice, or null. */
  fileMenu(path: string): Promise<FileAction | null>
  renameFile(path: string, name: string): Promise<Sketch>
  /** Moves a file to the Trash. */
  deleteFile(path: string): Promise<Sketch>
  readFile(path: string): Promise<string>
  writeFile(path: string, content: string): Promise<void>
  boards(): Promise<BoardsState>
  refreshBoards(): Promise<BoardsState>
  chooseBoard(board: Board): Promise<void>
  /** The chosen board's options. Most Arduino boards have none. */
  boardOptions(): Promise<BoardOption[]>
  setBoardOption(id: string, value: string): Promise<BoardOption[]>
  installPackage(id: string): Promise<BoardsState>
  /** Resolves to null if the person decides to keep it. */
  removePackage(id: string): Promise<BoardsState | null>
  addBoardSource(url: string): Promise<BoardsState>
  removeBoardSource(url: string): Promise<BoardsState>
  libraries(): Promise<LibrariesState>
  refreshLibraries(): Promise<LibrariesState>
  searchLibraries(query: string): Promise<CatalogLibrary[]>
  installLibrary(name: string): Promise<LibrariesState>
  /** Resolves to null if the person cancels. */
  importLibrary(): Promise<LibrariesState | null>
  removeLibrary(name: string): Promise<LibrariesState | null>
  cancelToolChange(): void
  onToolProgress(listener: (progress: ToolProgress) => void): () => void
  devices(): Promise<DeviceState>
  onDevices(listener: (state: DeviceState) => void): () => void
  languageState(): Promise<LanguageState>
  onLanguageState(listener: (state: LanguageState) => void): () => void
  /** Everything the language server finds wrong in one open file, sent again after each change. */
  onLanguageProblems(listener: (path: string, problems: Problem[]) => void): () => void
  openInLanguage(path: string, text: string): void
  changeInLanguage(path: string, edits: LanguageEdit[]): void
  closeInLanguage(path: string): void
  /** The language server's answer, or null when it has none. */
  askLanguage(question: LanguageQuestion, path: string, line: number, character: number, trigger?: string): Promise<unknown>
  preferences(): Promise<Preferences>
  /** Saves a change and gives all settings. */
  changePreferences(change: Partial<Preferences>): Promise<Preferences>
  /** Asks a connected board what it is. Restarts it, but writes nothing. */
  detectBoard(port: string): Promise<DetectedBoard>
  /** Space used by board packages, in bytes. */
  packagesSize(): Promise<number>
  /** Space used by files left over from installs, which can be removed. */
  downloadsSize(): Promise<number>
  clearDownloads(): Promise<number>
  verify(): Promise<BuildResult>
  /** Compiles the sketch, then sends it to the board on a port. */
  upload(port: string): Promise<BuildResult>
  /** Clears the program and saved data from the board. The open sketch isn't touched. */
  flush(port: string): Promise<BuildResult>
  /** Called when compiling is done and sending begins. */
  onUploading(listener: () => void): () => void
  /** Raspberry Pis that the person added. */
  pis(): Promise<PisState>
  /** Called when the connection to the chosen Pi opens or is lost. */
  onPis(listener: (state: PisState) => void): () => void
  /** Connects with a password, which isn't saved, or without one with the person's own SSH key. Then chooses the Pi. */
  addPi(host: string, user: string, password: string): Promise<PisState>
  choosePi(id: string): Promise<PisState>
  removePi(id: string): Promise<PisState>
  /** What is in a folder on the Pi. Paths are relative to the home folder, which is "". */
  piFiles(id: string, folder: string): Promise<PiFile[]>
  readPiFile(id: string, path: string): Promise<string>
  writePiFile(id: string, path: string, text: string): Promise<void>
  createPiFile(id: string, folder: string, name: string, kind: NewItem): Promise<void>
  renamePiFile(id: string, path: string, name: string): Promise<void>
  /** Asks first, because the Pi has no Trash. Gives false if the person cancels. */
  deletePiFile(id: string, path: string): Promise<boolean>
  /** Shows the menu for a file or folder on the Pi and gives the choice, or null. */
  piMenu(path: string, folder: boolean): Promise<FolderAction | null>
  /** Sends the Python project to the chosen Pi and runs it. Resolves when the program ends. */
  runOnPi(): Promise<BuildResult>
  /** Called when the program on the Pi starts. */
  onProgramStarted(listener: () => void): () => void
  onProgramText(listener: (text: string) => void): () => void
  stopBuild(): void
  /** Starts the person's shell in the sketch's folder if it isn't running. Gives what it has shown so far. */
  openTerminal(cols: number, rows: number): Promise<string>
  writeTerminal(text: string): void
  resizeTerminal(cols: number, rows: number): void
  closeTerminal(): Promise<void>
  onTerminalText(listener: (text: string) => void): () => void
  /** Called when the shell ends by itself, such as after "exit". */
  onTerminalEnd(listener: () => void): () => void
  serialState(): Promise<SerialState>
  onSerialState(listener: (state: SerialState) => void): () => void
  /** Text from the board, in pieces that can end anywhere. */
  onSerialText(listener: (text: string) => void): () => void
  openSerial(port: string, baud: number): Promise<void>
  closeSerial(): Promise<void>
  sendSerial(text: string): Promise<void>
  /** Asks where to save the log. Resolves to false if the person cancels. */
  saveSerialLog(text: string): Promise<boolean>
  copyText(text: string): Promise<void>
  setUnsaved(hasUnsaved: boolean): void
  askUnsaved(path: string): Promise<UnsavedChoice>
  closeWindow(): void
  onMenu(listener: (command: MenuCommand) => void): () => void
}
