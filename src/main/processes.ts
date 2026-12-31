import { execFileSync, spawn } from 'node:child_process'

/** Stops a program and everything it started, including programs that moved to a process group of their own. */
export function stopTree(pid: number): void {
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true })
    return
  }
  // Find them all first: once a parent stops, nothing links its children to it.
  const found = [pid]
  try {
    const list = execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' })
      .trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number))
    for (const parent of found) {
      for (const [child, owner] of list) if (owner === parent) found.push(child!)
    }
  } catch {
    // Without the list, stopping the program itself is still worth doing.
  }
  for (const target of found) {
    try {
      process.kill(target, 'SIGTERM')
    } catch {
      // It finished on its own first.
    }
  }
}
