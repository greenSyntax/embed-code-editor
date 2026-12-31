import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import { app } from 'electron'
import type { Board, BuildResult, DetectedBoard, MemoryUse, Problem, UploadResult } from '../shared/api'
import { placeSemicolon } from '../shared/semicolon'
import { sourceArgs } from './boards'
import { oneAtATime, runTool, wasStopped } from './runner'
import { preferences } from './settings'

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

interface UploadReport {
  error?: string
  stdout?: string
  stderr?: string
  /** Holds the text instead when the upload fails. */
  output?: { stdout?: string; stderr?: string }
  updated_upload_port?: { address?: string }
}

// True for the whole job, so a stop between two programs isn't lost.


/** Stops compiling or uploading, along with every program that was started for it. */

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

async function findProblems(root: string, items: Diagnostic[]): Promise<Problem[]> {
  return Promise.all(items.map(async (item) => {
    const problem = toProblem(root, item)
    if (!problem.path) return problem
    return placeSemicolon(problem, await readFile(join(root, problem.path), 'utf8').catch(() => ''))
  }))
}

function memory(report: CompileReport, name: string): MemoryUse | null {
  const section = report.builder_result?.executable_sections_size?.find((item) => item.name === name)
  if (section?.max_size) return { used: section.size, max: section.max_size }
  // The ESP8266 package only prints its sizes, as in "Code in flash (default), used 238720 / 1048576 bytes (22%)".
  const label = name === 'text' ? 'Code in flash' : 'Variables and constants in RAM'
  const found = new RegExp(`${label}.*, used (\\d+) / (\\d+) bytes`).exec(joinText(report.compiler_out, report.compiler_err))
  return found ? { used: Number(found[1]), max: Number(found[2]) } : null
}

/** Each sketch and board has its own build folder, which makes the next build faster. */
function buildFolder(root: string, board: Board): string {
  const id = createHash('sha256').update(`${board.fqbn}\n${root}`).digest('hex').slice(0, 16)
  return join(app.getPath('userData'), 'builds', id)
}

/** Files that were already compiled don't show their warnings again, so compile them anew when the level changes. */
async function useWarnings(folder: string, level: string): Promise<void> {
  const note = `${folder}.warnings`
  const last = await readFile(note, 'utf8').catch(() => 'default')
  if (last === level) return
  await Promise.all(['sketch', 'libraries'].map((part) => rm(join(folder, part), { recursive: true, force: true })))
  await mkdir(folder, { recursive: true })
  await writeFile(note, level)
}

async function compile(root: string, board: Board): Promise<BuildResult> {
  const empty = { problems: [], flash: null, ram: null, upload: null }
  const stoppedResult: BuildResult = { status: 'stopped', output: 'Build stopped.', ...empty }
  const { warnings, fullOutput } = preferences()
  const folder = buildFolder(root, board)
  await useWarnings(folder, warnings)
  if (wasStopped()) return stoppedResult
  const { out, err } = await runTool([
    'compile', '--json', '--warnings', warnings,
    ...(fullOutput ? ['--verbose'] : []),
    '--fqbn', board.fqbn,
    ...sourceArgs(),
    '--build-path', folder,
    root
  ])
  if (wasStopped()) return stoppedResult

  let report: CompileReport
  try {
    report = JSON.parse(out) as CompileReport
  } catch {
    return { status: 'failed', output: (err || out || 'The build tool stopped unexpectedly.').trim(), ...empty }
  }
  const log = joinText(report.compiler_out, report.compiler_err, err, report.success ? '' : report.error)
  return {
    status: report.success ? 'ok' : 'failed',
    output: /bad CPU type/i.test(log)
      ? `This board's compiler needs Rosetta. Install it with: softwareupdate --install-rosetta\n\n${log}`
      : log,
    problems: await findProblems(root, report.builder_result?.diagnostics ?? []),
    flash: memory(report, 'text'),
    ram: memory(report, 'data'),
    upload: null
  }
}

const joinText = (...parts: (string | undefined)[]): string =>
  parts.map((text) => text?.trim()).filter(Boolean).join('\n')

/** Explains the usual reasons an upload fails. The upload tools word them in many ways. */
function uploadHint(text: string, board: Board): string | null {
  if (/permission denied/i.test(text) && process.platform === 'linux') {
    return 'You don\'t have permission to use this port. Add yourself to the "dialout" group, then sign in again.'
  }
  if (/resource busy|access is denied|permission denied|port is busy|exclusively lock/i.test(text)) {
    return 'Another app is using this port. Close it, then try again.'
  }
  // avrdude also says it couldn't open the port when the board gives no proper answer, so look for that first.
  if (/failed to connect to esp/i.test(text)) {
    return "The board didn't answer. Hold its BOOT or FLASH button while the upload starts, then try again."
  }
  if (/no drive to deploy/i.test(text)) {
    return "The board didn't answer. Unplug it, hold its BOOTSEL button while you plug it back in, then try again."
  }
  if (/not in sync|not responding|timed? ?out|no response/i.test(text)) {
    return `The board didn't answer. Check that it is ${/^[aeiou]/i.test(board.name) ? 'an' : 'a'} ${board.name}, and that the right device is chosen.`
  }
  if (/no such file|cannot find the file|(can't|cannot|could not|unable to) open (port|device)/i.test(text)) {
    return "The board's port couldn't be opened. Check the USB cable, then try again."
  }
  return null
}

async function send(root: string, board: Board, port: string): Promise<UploadResult> {
  const stoppedResult: UploadResult = {
    status: 'stopped',
    output: 'Upload stopped. The board may not work until you upload again.',
    hint: null,
    port
  }
  if (wasStopped()) return stoppedResult
  const { out, err } = await runTool([
    'upload', '--json',
    ...(preferences().fullOutput ? ['--verbose'] : []),
    '--fqbn', board.fqbn,
    ...sourceArgs(),
    '--port', port,
    '--input-dir', buildFolder(root, board),
    root
  ])
  if (wasStopped()) return stoppedResult

  let report: UploadReport
  try {
    // A failed upload is reported on the error stream.
    report = JSON.parse(out.trim() || err) as UploadReport
  } catch {
    return { status: 'failed', output: (err || out || 'The upload tool stopped unexpectedly.').trim(), hint: null, port }
  }
  const { stdout, stderr } = report.output ?? report
  const output = joinText(stdout, stderr, report.error)
  return report.error
    ? { status: 'failed', output, hint: uploadHint(output, board), port }
    : { status: 'ok', output, hint: null, port: report.updated_upload_port?.address || port }
}

export const verifySketch = (sketchRoot: string, board: Board): Promise<BuildResult> =>
  oneAtATime(async () => compile(await realpath(sketchRoot), board))

/** Compiles the sketch and, if that works, sends it to the board. */
export const uploadSketch = (
  sketchRoot: string, board: Board, port: string, check: () => Promise<DetectedBoard | null>, onSending: () => Promise<void>
): Promise<BuildResult> =>
  oneAtATime(async () => {
    const root = await realpath(sketchRoot)
    const wrong = await check()
    if (wrong) {
      return { status: 'failed', output: `The connected board is ${wrong.name}, but ${board.name} is chosen.`, problems: [], flash: null, ram: null, upload: null, wrongBoard: wrong }
    }
    const build = await compile(root, board)
    if (build.status !== 'ok') return build
    await onSending()
    return { ...build, upload: await send(root, board, port) }
  })

// Sending this replaces the program. An Uno's bootloader can't reach the EEPROM, so the sketch clears that itself,
// skipping bytes that are already empty because each one wears out after about 100,000 writes.
const EMPTY_SKETCH = `#if defined(ARDUINO_ARCH_AVR) && defined(E2END)
#include <avr/eeprom.h>
void setup() {
  for (unsigned int i = 0; i <= E2END; i++) eeprom_update_byte((uint8_t *)i, 0xFF);
}
#else
void setup() {}
#endif
void loop() {}
`

/** A sketch in the app's own folder that clears the board it is sent to. */
export async function emptySketch(): Promise<string> {
  const folder = join(app.getPath('userData'), 'Flush')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'Flush.ino'), EMPTY_SKETCH)
  return folder
}
