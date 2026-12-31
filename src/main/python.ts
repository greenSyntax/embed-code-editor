import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { app } from 'electron'
import type { BuildResult, Problem } from '../shared/api'
import { runProgram, wasStopped } from './runner'

// Checks Python with Pyright, which also gives its code suggestions. See language.ts.
// Nothing is run: it only reads the code, and it doesn't need Python on this computer.

const TIME_LIMIT = 30_000
const UNDEFINED = 'reportUndefinedVariable'
const MISSING = 'reportMissingImports'

/** Only mistakes that are certain. Libraries on the Raspberry Pi can't be seen from here. */
const RULES = { [UNDEFINED]: 'warning', [MISSING]: 'information', reportMissingModuleSource: 'none' }

export interface PythonMessage {
  range: { start: { line: number; character: number } }
  message: string
  /** Absent for code that Python can't read at all. */
  rule?: string
  severity: 'error' | 'other'
}

export function pythonTools(): { program: string; server: string; checker: string; stubs: string; env: NodeJS.ProcessEnv } {
  const folder = app.isPackaged ? join(process.resourcesPath, 'pyright') : join(app.getAppPath(), 'node_modules', 'pyright')
  const stubs = app.isPackaged ? join(process.resourcesPath, 'python') : join(app.getAppPath(), 'assets', 'python')
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(path|pythonpath|node_options)$/i.test(name)))
  return {
    // Electron can run Node.js programs.
    program: process.execPath,
    server: join(folder, 'langserver.index.js'),
    checker: join(folder, 'index.js'),
    stubs,
    // Without programs to find, it doesn't start this computer's Python. On a new Mac that would ask to install Xcode's tools.
    env: { ...env, PATH: stubs, ELECTRON_RUN_AS_NODE: '1' }
  }
}

/** Answers the settings that the language server asks for. */
export function pythonSettings(section: string | undefined): unknown {
  const analysis = {
    typeCheckingMode: 'off', diagnosticMode: 'openFilesOnly', autoImportCompletions: false,
    stubPath: pythonTools().stubs, diagnosticSeverityOverrides: RULES
  }
  return section === 'python.analysis' ? analysis : section === 'python' ? { analysis } : section === 'pyright' ? {} : null
}

export function pythonProblems(path: string, messages: PythonMessage[], text: string): Problem[] {
  // After "from library import *" with a library that isn't here, any name could come from it.
  const missing = messages.filter(({ rule }) => rule === MISSING).map(({ message }) => /"([^"]+)"/.exec(message)?.[1])
  const guessing = [...text.matchAll(/^[ \t]*from[ \t]+(\S+)[ \t]+import[ \t]*\*/gm)].some(([, name]) => missing.includes(name))
  const lines = new Set<number>()
  return messages.flatMap(({ range: { start }, message, rule, severity }) => {
    const broken = !rule && severity === 'error'
    if (!broken && (rule !== UNDEFINED || guessing)) return []
    // One mistake often causes more messages on its line. The first is the useful one.
    if (broken && lines.has(start.line)) return []
    if (broken) lines.add(start.line)
    return [{
      path, file: path, line: start.line + 1, column: start.character + 1, severity: broken ? 'error' as const : 'warning' as const,
      message: message.split('\n', 1)[0]!, hint: null, missingHeader: null
    }]
  })
}

/** Reads every Python file of a project and gives the mistakes in it. Use inside oneAtATime(). */
export async function checkPython(root: string, files: string[]): Promise<BuildResult> {
  const { program, checker, stubs, env } = pythonTools()
  if (!existsSync(checker)) throw new Error('The Python tools are missing. Run "npm install" in the project folder.')
  await mkdir(join(app.getPath('userData'), 'language'), { recursive: true })
  const folder = await mkdtemp(join(app.getPath('userData'), 'language', 'check-'))
  try {
    const paths = files.filter((path) => /\.py$/i.test(path))
    const config = join(folder, 'pyrightconfig.json')
    // It ignores full paths in this file.
    const from = await realpath(folder)
    const local = (path: string): string => relative(from, path).split(sep).join('/')
    await writeFile(config, JSON.stringify({
      include: paths.map((path) => local(join(root, path))), exclude: [], extraPaths: [local(root)], stubPath: local(stubs),
      pythonPlatform: 'Linux', typeCheckingMode: 'off', ...RULES
    }))
    const { out, err } = await runProgram(program, [checker, '--outputjson', '-p', config], env, TIME_LIMIT)
    const result = (status: BuildResult['status'], problems: Problem[] = [], output = ''): BuildResult =>
      ({ status, output, problems, flash: null, ram: null, upload: null })
    if (wasStopped()) return result('stopped')
    let found: { file: string; severity: string; message: string; rule?: string; range?: PythonMessage['range'] }[]
    try {
      found = (JSON.parse(out) as { generalDiagnostics: typeof found }).generalDiagnostics
    } catch {
      throw new Error(`The code could not be checked. ${err.trim().split('\n').pop() ?? ''}`.trim())
    }
    const problems = (await Promise.all(paths.map(async (path) => {
      const own = found.filter(({ file, range }) => range && relative(root, file).split(sep).join('/') === path)
      return own.length ? pythonProblems(path, own.map(({ severity, ...rest }) => ({ ...rest, range: rest.range!, severity: severity === 'error' ? 'error' : 'other' })), await readFile(join(root, path), 'utf8')) : []
    }))).flat()
    return result(
      problems.some(({ severity }) => severity === 'error') ? 'failed' : 'ok', problems,
      problems.map(({ path, line, severity, message }) => `${path}:${line}: ${severity}: ${message}`).join('\n') || 'No mistakes found.'
    )
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}
