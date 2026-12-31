import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import { app } from 'electron'
import type { Board, BuildResult, MemoryUse, Problem } from '../shared/api'
import { sourceArgs } from './boards'
import { arduinoTools, MISSING_TOOLS } from './tools'

interface Note {
  message?: string
}
interface Diagnostic extends Note {
  severity?: string
  file?: string
  line?: number
  column?: number
  notes?: Note[]
}
interface CompileReport {
  success?: boolean
  error?: string
  compiler_out?: string
  compiler_err?: string
  builder_result?: {
    executable_sections_size?: { name: string; size: number; max_size?: number }[]
    diagnostics?: Diagnostic[]
  }
}

let running: ChildProcess | null = null
// True from the request until the compiler starts, so a stop in between isn't lost.
let starting = false
let stopped = false

export const isBuilding = (): boolean => starting || running !== null

/** Stops the build and the compilers it started. */
export function stopBuild(): void {
  if (!isBuilding()) return
  stopped = true
  if (!running?.pid) return
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(running.pid), '/T', '/F'])
  else {
    try {
      process.kill(-running.pid, 'SIGTERM')
    } catch {
      // It finished on its own first.
    }
  }
}

const firstLine = (text = ''): string => text.split('\n', 1)[0]!.trim()

function toProblem(root: string, item: Diagnostic): Problem {
  const file = item.file ?? ''
  const path = file ? relative(root, file) : ''
  const inside = path !== '' && !path.startsWith('..') && !isAbsolute(path)
  const message = firstLine(item.message)
  const header = /^(.+\.h(?:pp)?): No such file or directory$/.exec(message)?.[1]
  return {
    path: inside ? path.split(sep).join('/') : null,
    file: basename(file),
    line: item.line ?? 1,
    column: item.column ?? 1,
    severity: item.severity === 'WARNING' ? 'warning' : 'error',
    message,
    missingHeader: header ?? null,
    hint: header
      ? `The library that provides ${header} isn't installed.`
      : firstLine(item.notes?.[0]?.message) || null
  }
}

function memory(report: CompileReport, name: string): MemoryUse | null {
  const section = report.builder_result?.executable_sections_size?.find((item) => item.name === name)
  return section?.max_size ? { used: section.size, max: section.max_size } : null
}

export async function verifySketch(sketchRoot: string, board: Board): Promise<BuildResult> {
  if (isBuilding()) throw new Error('A build is already running.')
  const { cli, env } = arduinoTools()
  if (!existsSync(cli)) throw new Error(MISSING_TOOLS)

  const empty = { problems: [], flash: null, ram: null }
  const stoppedResult: BuildResult = { status: 'stopped', output: 'Build stopped.', ...empty }
  stopped = false
  starting = true
  let root: string
  try {
    root = await realpath(sketchRoot)
  } finally {
    starting = false
  }
  if (stopped) return stoppedResult
  const data = app.getPath('userData')
  const id = createHash('sha256').update(`${board.fqbn}\n${root}`).digest('hex').slice(0, 16)
  const args = [
    'compile', '--json', '--warnings', 'default',
    '--fqbn', board.fqbn,
    ...sourceArgs(),
    '--build-path', join(data, 'builds', id),
    root
  ]
  const child = spawn(cli, args, {
    detached: process.platform !== 'win32',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env
  })
  running = child

  let out = ''
  let err = ''
  child.stdout.setEncoding('utf8').on('data', (text: string) => (out += text))
  child.stderr.setEncoding('utf8').on('data', (text: string) => (err += text))
  try {
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', () => resolve())
    })
  } finally {
    running = null
  }

  if (stopped) return stoppedResult

  let report: CompileReport
  try {
    report = JSON.parse(out) as CompileReport
  } catch {
    return { status: 'failed', output: (err || out || 'The build tool stopped unexpectedly.').trim(), ...empty }
  }
  const log = [report.compiler_out, report.compiler_err, err, report.success ? '' : report.error]
    .map((text) => text?.trim())
    .filter(Boolean)
    .join('\n')
  return {
    status: report.success ? 'ok' : 'failed',
    output: /bad CPU type/i.test(log)
      ? `This board's compiler needs Rosetta. Install it with: softwareupdate --install-rosetta\n\n${log}`
      : log,
    problems: (report.builder_result?.diagnostics ?? []).map((item) => toProblem(root, item)),
    flash: memory(report, 'text'),
    ram: memory(report, 'data')
  }
}
