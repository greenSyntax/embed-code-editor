import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, join, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { app } from 'electron'
import type { Board, LanguageEdit, LanguageQuestion, LanguageState, Problem, SketchKind } from '../shared/api'
import { boardSources } from './boards'
import { pythonProblems, pythonSettings, pythonTools } from './python'
import { isInside } from './sketch'
import { setUpTools } from './cli'
import { arduinoTools, languageTools } from './tools'

// Runs Arduino Language Server, which reads the sketch, the board's files and the libraries.
// Python projects use Pyright instead, which needs no board.
// Each talks over stdin and stdout in the Language Server Protocol. One runs at a time, for the open sketch.

const ANSWER_TIMEOUT = 30_000
const MAX_CRASHES = 3
const CRASH_WINDOW = 60_000

const METHODS: Record<LanguageQuestion, string> = {
  completion: 'textDocument/completion',
  signature: 'textDocument/signatureHelp',
  hover: 'textDocument/hover'
}
const CAPABILITIES = {
  textDocument: {
    completion: { completionItem: { snippetSupport: true, documentationFormat: ['markdown'] } },
    hover: { contentFormat: ['markdown'] },
    signatureHelp: { signatureInformation: { documentationFormat: ['markdown'] } }
  }
}

interface Diagnostics {
  uri: string
  diagnostics: { range: { start: { line: number; character: number } }; severity?: number; source?: string; code?: unknown; message: string }[]
}
interface Message {
  id?: number | string
  method?: string
  params?: unknown
  result?: unknown
  error?: { message: string }
}

let session: Session | null = null
let report: (state: LanguageState) => void = () => {}
let reportProblems: (path: string, problems: Problem[]) => void = () => {}
let state: LanguageState = { status: 'off', reason: null }
let crashes: number[] = []
// Changes with every start and stop, so a slow start can tell it is out of date.
let turn = 0

export const languageState = (): LanguageState => state

export function onLanguageState(listener: (state: LanguageState) => void): void {
  report = listener
}

export function onLanguageProblems(listener: (path: string, problems: Problem[]) => void): void {
  reportProblems = listener
}

function setState(next: LanguageState): void {
  state = next
  report(next)
}

/** The lines that differ between two texts, as one edit. */
function difference(before: string, after: string): LanguageEdit {
  const [old, next] = [before.split('\n'), after.split('\n')]
  // At least one line stays on each side, so the edit always has whole lines to replace.
  const most = Math.min(old.length, next.length) - 1
  let top = 0
  while (top < most && old[top] === next[top]) top++
  let bottom = 0
  while (top + bottom < most && old[old.length - 1 - bottom] === next[next.length - 1 - bottom]) bottom++
  const text = next.slice(top, next.length - bottom).join('\n')
  return bottom
    ? { range: { start: { line: top, character: 0 }, end: { line: old.length - bottom, character: 0 } }, text: `${text}\n` }
    : { range: { start: { line: top, character: 0 }, end: { line: old.length - 1, character: old.at(-1)!.length } }, text }
}

const workFolder = (): string => join(app.getPath('userData'), 'language')

class Session {
  private readonly child: ChildProcess
  private readonly waiting = new Map<number, (result: unknown) => void>()
  private readonly versions = new Map<string, number>()
  private input = Buffer.alloc(0)
  private nextId = 1
  private stopping = false

  constructor(
    private readonly kind: SketchKind,
    private readonly root: string,
    folder: string,
    server: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    onCrash: () => void
  ) {
    this.child = spawn(server, args, {
      cwd: folder,
      env,
      windowsHide: true,
      // Its own group, so clangd and any compiler stop with it.
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'ignore']
    })
    this.child.stdout!.on('data', (chunk: Buffer) => this.read(chunk))
    // Writing to a server that has just quit must not take the app down.
    this.child.stdin!.on('error', () => {})
    let ended = false
    const end = (): void => {
      if (ended) return
      ended = true
      for (const answer of this.waiting.values()) answer(null)
      this.waiting.clear()
      this.killGroup()
      void rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
      if (!this.stopping) onCrash()
    }
    this.child.once('error', end)
    this.child.once('close', end)
  }

  async start(): Promise<void> {
    await this.request('initialize', {
      processId: process.pid,
      rootUri: pathToFileURL(this.root).href,
      ...(this.kind === 'python'
        ? { workspaceFolders: [{ uri: pathToFileURL(this.root).href, name: basename(this.root) }], capabilities: { ...CAPABILITIES, workspace: { configuration: true, workspaceFolders: true } } }
        : { capabilities: CAPABILITIES })
    })
    this.send({ method: 'initialized', params: {} })
  }

  stop(): void {
    this.stopping = true
    this.killGroup()
  }

  open(path: string, text: string): void {
    const uri = this.uri(path)
    if (!uri || this.versions.has(path) || /\.py$/i.test(path) !== (this.kind === 'python')) return
    // The server first reads the sketch from disk and expects files to open the same way.
    // Unsaved changes have to follow as an edit, or its positions are wrong.
    let saved = text
    try {
      saved = readFileSync(join(this.root, path), 'utf8')
    } catch {
      // It was deleted or moved in another app.
    }
    this.versions.set(path, 1)
    this.send({
      method: 'textDocument/didOpen',
      params: { textDocument: { uri, languageId: this.kind === 'python' ? 'python' : 'cpp', version: 1, text: saved } }
    })
    if (saved !== text) this.change(path, [difference(saved, text)])
  }

  change(path: string, edits: LanguageEdit[]): void {
    const version = (this.versions.get(path) ?? 0) + 1
    // Unknown files belong to an earlier session. They are opened again with their full text.
    if (version === 1) return
    this.versions.set(path, version)
    this.send({
      method: 'textDocument/didChange',
      params: { textDocument: { uri: this.uri(path), version }, contentChanges: edits }
    })
  }

  close(path: string): void {
    if (!this.versions.delete(path)) return
    this.send({ method: 'textDocument/didClose', params: { textDocument: { uri: this.uri(path) } } })
  }

  ask(question: LanguageQuestion, path: string, line: number, character: number, trigger?: string): Promise<unknown> {
    if (!this.versions.has(path)) return Promise.resolve(null)
    return this.request(METHODS[question], {
      textDocument: { uri: this.uri(path) },
      position: { line, character },
      ...(question === 'completion'
        ? { context: trigger ? { triggerKind: 2, triggerCharacter: trigger } : { triggerKind: 1 } }
        : {})
    })
  }

  private uri(path: string): string | null {
    const file = join(this.root, path)
    return isInside(this.root, file) ? pathToFileURL(file).href : null
  }

  private request(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(null), ANSWER_TIMEOUT)
      const finish = (result: unknown): void => {
        clearTimeout(timer)
        this.waiting.delete(id)
        resolve(result)
      }
      this.waiting.set(id, finish)
      this.send({ id, method, params })
    })
  }

  private send(message: Message): void {
    if (!this.child.stdin!.writable) return
    const body = JSON.stringify({ jsonrpc: '2.0', ...message })
    this.child.stdin!.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
  }

  private read(chunk: Buffer): void {
    this.input = Buffer.concat([this.input, chunk])
    for (;;) {
      const headerEnd = this.input.indexOf('\r\n\r\n')
      if (headerEnd < 0) return
      const length = Number(/Content-Length: (\d+)/i.exec(this.input.toString('latin1', 0, headerEnd))?.[1])
      const start = headerEnd + 4
      if (!Number.isFinite(length)) return this.stopReading()
      if (this.input.length < start + length) return
      const body = this.input.toString('utf8', start, start + length)
      this.input = this.input.subarray(start + length)
      try {
        this.receive(JSON.parse(body) as Message)
      } catch {
        // One unreadable message doesn't affect the next.
      }
    }
  }

  private receive(message: Message): void {
    if (message.method) {
      // It waits for a reply to every request. Most only ask permission, such as to show progress.
      if (message.id !== undefined) {
        const { items } = (message.params ?? {}) as { items?: { section?: string }[] }
        this.send({ id: message.id, result: message.method === 'workspace/configuration' ? (items ?? []).map(({ section }) => pythonSettings(section)) : null })
      }
      else if (message.method === 'textDocument/publishDiagnostics' && !this.stopping) this.findProblems(message.params as Diagnostics)
    } else if (typeof message.id === 'number') {
      this.waiting.get(message.id)?.(message.error ? null : message.result)
    }
  }

  private findProblems({ uri, diagnostics }: Diagnostics): void {
    const file = fileURLToPath(uri)
    if (!isInside(this.root, file)) return
    const path = relative(this.root, file).split(sep).join('/')
    // A file that was just closed has nothing to show.
    if (!this.versions.has(path)) return
    if (this.kind === 'python') {
      let saved = ''
      try {
        saved = readFileSync(file, 'utf8')
      } catch {
        // It was deleted or moved in another app.
      }
      return reportProblems(path, pythonProblems(path, diagnostics.map(({ range, message, severity, code }) => (
        { range, message, severity: severity === 1 ? 'error' : 'other', ...(typeof code === 'string' ? { rule: code } : {}) }
      )), saved))
    }
    // The compiler itself is "clang". Other sources give style tips, such as unused #include lines.
    reportProblems(path, diagnostics.filter(({ severity = 1, source }) => source === 'clang' && severity <= 2).map(({ range, severity, message }) => {
      const text = message.split('\n', 1)[0]!.replace(/ \(fix(es)? available\)$/, '')
      const header = /^'(.+\.h(?:pp)?)' file not found$/.exec(text)?.[1]
      return {
        path,
        file: basename(path),
        line: range.start.line + 1,
        column: range.start.character + 1,
        severity: severity === 2 ? 'warning' : 'error',
        message: text,
        hint: header ? `The library that provides ${header} isn't installed.` : null,
        missingHeader: header ?? null
      }
    }))
  }

  /** Without a readable header there is no way to find the next message. */
  private stopReading(): void {
    this.input = Buffer.alloc(0)
    this.killGroup()
  }

  private killGroup(): void {
    const { pid } = this.child
    if (!pid) return
    if (process.platform === 'win32') {
      if (this.child.exitCode === null) spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true })
      return
    }
    try {
      process.kill(-pid, 'SIGTERM')
    } catch {
      // Everything has already stopped.
    }
  }
}

/** Starts reading a sketch, replacing whatever ran before. */
export async function startLanguage(sketchRoot: string | null, board: Board | null, kind: SketchKind): Promise<void> {
  crashes = []
  await start(sketchRoot, board, kind)
}

/** The language server's program, for a sketch or a Python project, and a new folder for it to work in. */
async function prepare(board: Board | null): Promise<{ folder: string; server: string; args: string[]; env: NodeJS.ProcessEnv }> {
  await mkdir(workFolder(), { recursive: true })
  const folder = await mkdtemp(join(workFolder(), 'run-'))
  if (!board) {
    const { program, server, env } = pythonTools()
    return { folder, server: program, args: [server, '--stdio'], env }
  }
  const { cli, env } = arduinoTools()
  const { server, clangd } = languageTools()
  const config = join(folder, 'arduino-cli.yaml')
  await writeFile(config, `board_manager:\n  additional_urls: ${JSON.stringify(boardSources())}\n`)
  // clangd reads this for the server's copy of the sketch. It gives up on processor names it doesn't know,
  // such as "esp-base" on the ESP32-C3. They only matter for making fast programs.
  await writeFile(join(folder, '.clangd'), 'CompileFlags:\n  Remove: [-mtune=*]\n')
  return { folder, server, args: ['-cli', cli, '-cli-config', config, '-clangd', clangd, '-fqbn', board.fqbn, '-board-name', board.name, '-jobs', '2'], env }
}

async function start(sketchRoot: string | null, board: Board | null, kind: SketchKind): Promise<void> {
  stopLanguage()
  const mine = turn
  if (!sketchRoot) return
  const python = kind === 'python'
  if (!python && !board) return setState({ status: 'off', reason: 'Choose a board to get code suggestions.' })
  const needed = python ? [pythonTools().server] : [arduinoTools().cli, ...Object.values(languageTools())]
  if (!needed.every((file) => existsSync(file))) {
    return setState({ status: 'off', reason: `The code suggestion tools are missing. Run "npm ${python ? 'install' : 'run setup'}" in the project folder.` })
  }
  // The server uses arduino-cli as well.
  const set = python || (await setUpTools().then(() => true, () => false))
  if (turn !== mine) return
  if (!set) return setState({ status: 'off', reason: 'Install a board package to get code suggestions.' })
  setState({ status: 'starting', reason: null })
  try {
    const root = await realpath(sketchRoot)
    const { folder, server, args, env } = await prepare(python ? null : board)
    if (mine !== turn) return void (await rm(folder, { recursive: true, force: true }))
    // The server keeps its own build in the temporary folder.
    const next = new Session(kind, root, folder, server, args, { ...env, TMPDIR: folder, TMP: folder, TEMP: folder }, () => {
      if (mine !== turn) return
      session = null
      const now = Date.now()
      crashes = [...crashes.filter((time) => now - time < CRASH_WINDOW), now]
      if (crashes.length < MAX_CRASHES) return void start(sketchRoot, board, kind)
      setState({
        status: 'off',
        reason: python ? "Code suggestions couldn't start." : `Code suggestions couldn't start. Check that the package for ${board!.name} is installed.`
      })
    })
    session = next
    await next.start()
    if (mine === turn && session === next) setState({ status: 'ready', reason: null })
  } catch {
    if (mine === turn) setState({ status: 'off', reason: "Code suggestions couldn't start." })
  }
}

export function stopLanguage(): void {
  turn++
  session?.stop()
  session = null
  if (state.status !== 'off') setState({ status: 'off', reason: null })
}

/** Removes folders left behind if the app was closed by force. */
export const cleanLanguage = (): void => rmSync(workFolder(), { recursive: true, force: true })

export const openInLanguage = (path: string, text: string): void => session?.open(path, text)
export const changeInLanguage = (path: string, edits: LanguageEdit[]): void => session?.change(path, edits)
export const closeInLanguage = (path: string): void => session?.close(path)
export const askLanguage = async (
  question: LanguageQuestion, path: string, line: number, character: number, trigger?: string
): Promise<unknown> => (question in METHODS && session ? session.ask(question, path, line, character, trigger) : null)
