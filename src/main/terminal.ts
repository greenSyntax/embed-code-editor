import { chmodSync, existsSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import { spawn, type IPty } from 'node-pty'
import { stopTree } from './processes'

// The console's Terminal: the person's own shell, in the sketch's folder.

/** Shown again after the page reloads. */
const MAX_KEPT = 100_000
const BATCH = 10

let shell: IPty | null = null
let kept = ''
let waiting = ''
let timer: NodeJS.Timeout | null = null
let onText: (text: string) => void = () => {}
let onEnd: () => void = () => {}

export function onTerminal(text: (text: string) => void, end: () => void): void {
  onText = text
  onEnd = end
}

const size = (value: number, most: number): number => Math.max(2, Math.min(most, Math.round(Number.isFinite(value) ? value : 80)))

/** node-pty's package loses the permission to run its helper on a Mac. */
function allowHelper(): void {
  // The installed app has it already, and can't be changed.
  if (process.platform !== 'darwin' || app.isPackaged) return
  const folder = dirname(createRequire(join(app.getAppPath(), 'package.json')).resolve('node-pty/package.json'))
  const helper = join(folder, 'prebuilds', `darwin-${process.arch}`, 'spawn-helper')
  if (existsSync(helper) && !(statSync(helper).mode & 0o100)) chmodSync(helper, 0o755)
}

/** The person's environment, without what npm and Electron added to it. */
const environment = (): Record<string, string> => ({
  ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    entry[1] !== undefined && !/^(npm_|ELECTRON_|EMBED_|NODE_ENV)/.test(entry[0]))),
  // Mac apps start without a language, and then letters such as é don't work.
  LANG: process.env.LANG ?? 'en_US.UTF-8',
  TERM_PROGRAM: 'Embed'
})

function flush(): void {
  timer = null
  if (waiting) onText(waiting)
  waiting = ''
}

/** Starts the shell if it isn't running, and gives what it has shown so far. */
export function openTerminal(folder: string | null, cols: number, rows: number): string {
  if (shell) {
    resizeTerminal(cols, rows)
    // It is part of the kept text already.
    waiting = ''
    return kept
  }
  allowHelper()
  const [program, args] = process.platform === 'win32' ? ['powershell.exe', []] : [process.env.SHELL || '/bin/sh', ['-l']]
  kept = ''
  waiting = ''
  const mine = spawn(program, args, {
    name: 'xterm-256color', cols: size(cols, 1000), rows: size(rows, 1000), cwd: folder ?? homedir(), env: environment()
  })
  shell = mine
  mine.onData((text) => {
    if (shell !== mine) return
    kept = (kept + text).slice(-MAX_KEPT)
    waiting += text
    timer ??= setTimeout(flush, BATCH)
  })
  mine.onExit(() => {
    if (shell !== mine) return
    if (timer) clearTimeout(timer)
    flush()
    shell = null
    onEnd()
  })
  return ''
}

export function writeTerminal(text: string): void {
  shell?.write(text)
}

export function resizeTerminal(cols: number, rows: number): void {
  try {
    shell?.resize(size(cols, 1000), size(rows, 1000))
  } catch {
    // The shell ended at the same moment.
  }
}

/** Ends the shell and everything started from it. */
export function closeTerminal(): void {
  const old = shell
  shell = null
  if (timer) clearTimeout(timer)
  timer = null
  if (!old) return
  stopTree(old.pid)
  try {
    // Shells ignore the usual request to stop, but not this one.
    old.kill()
  } catch {
    // It ended by itself first.
  }
}
