import { mkdir, readdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Sketch, SketchKind } from '../shared/api'

const CODE_EXTENSIONS = new Set(['.ino', '.pde', '.h', '.hh', '.hpp', '.c', '.cc', '.cpp', '.cxx', '.s'])
const SKIPPED_FOLDERS = new Set(['node_modules', 'build', '__pycache__', 'venv'])
const MAX_FILES = 500
const MAX_DEPTH = 6
const MAX_FILE_BYTES = 5 * 1024 * 1024

const TEMPLATE = `void setup() {
  // Runs once when the board starts.

}

void loop() {
  // Runs again and again.

}
`

const PYTHON_TEMPLATE = `from gpiozero import LED
from time import sleep

led = LED(17)

while True:
    led.toggle()
    print("On" if led.is_lit else "Off")
    sleep(1)
`
/** The file that runs in a Python project, unless there is only another one. */
const PYTHON_MAIN = 'main.py'

export function isInside(root: string, target: string): boolean {
  const path = relative(root, target)
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}

/** Resolves a sketch-relative path, refusing anything that leaves the sketch, symlinks included. */
async function resolveInside(root: string, path: string): Promise<string> {
  const target = join(root, path)
  const parent = await realpath(dirname(target))
  const real = await realpath(target).catch(() => join(parent, basename(target)))
  if (!isInside(root, real)) throw new Error('That file is outside the open sketch.')
  return real
}

async function listAll(root: string): Promise<{ files: string[]; folders: string[] }> {
  const files: string[] = []
  const folders: string[] = []
  const walk = async (folder: string, depth: number): Promise<void> => {
    const entries = await readdir(join(root, folder), { withFileTypes: true })
    // Code first and folders last, so a folder full of pictures can't use up the limit before the code.
    const rank = (entry: (typeof entries)[number]): number =>
      entry.isDirectory() ? 2 : CODE_EXTENSIONS.has(extname(entry.name).toLowerCase()) ? 0 : 1
    entries.sort((a, b) => rank(a) - rank(b))
    for (const entry of entries) {
      if (files.length >= MAX_FILES || entry.name.startsWith('.')) continue
      const path = folder ? `${folder}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (depth >= MAX_DEPTH || SKIPPED_FOLDERS.has(entry.name)) continue
        folders.push(path)
        await walk(path, depth + 1)
      } else if (entry.isFile()) {
        files.push(path)
      }
    }
  }
  await walk('', 0)
  return { files, folders: folders.sort((a, b) => a.localeCompare(b)) }
}

/** Loads a sketch from its folder or from any file directly inside it. */
export async function loadSketch(selected: string): Promise<Sketch> {
  const folder = (await stat(selected)).isDirectory() ? selected : dirname(selected)
  const root = await realpath(folder)
  const name = basename(root)
  const { files, folders } = await listAll(root)
  const isSketch = files.some((path) => path.endsWith('.ino'))
  const main = isSketch ? `${name}.ino` : PYTHON_MAIN
  const code = isSketch ? '.ino' : '.py'
  const rank = (path: string): number =>
    path === main ? 0 : path.includes('/') ? 3 : path.endsWith(code) ? 1 : 2
  files.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
  if (!files[0]?.endsWith(code) || (!isSketch && files[0].includes('/'))) {
    throw new Error(`"${name}" has no .ino or .py file, so there is nothing to run.`)
  }
  return { name, root, kind: isSketch ? 'arduino' : 'python', files, folders }
}

function assertSketchName(name: string): void {
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,62}$/.test(name)) {
    throw new Error('Sketch names can use letters, numbers, dashes, dots and underscores, with no spaces.')
  }
}

/** Renames without replacing anything. Changing only upper and lower case is allowed. */
async function renameSafely(from: string, to: string): Promise<void> {
  const [source, existing] = await Promise.all([stat(from), stat(to).catch(() => null)])
  if (existing && (existing.ino !== source.ino || existing.dev !== source.dev)) {
    throw new Error(`"${basename(to)}" already exists. Choose another name.`)
  }
  await rename(from, to)
}

/** Renames a sketch's folder and its main file, which Arduino needs to have the same name. */
export async function renameSketch(root: string, name: string): Promise<Sketch> {
  assertSketchName(name)
  const folder = join(dirname(root), name)
  const before = join(root, `${basename(root)}.ino`)
  const after = join(root, `${name}.ino`)
  const hasMain = await stat(before).then(() => true, () => false)
  if (hasMain) await renameSafely(before, after)
  try {
    await renameSafely(root, folder)
  } catch (error) {
    if (hasMain) await rename(after, before)
    throw error
  }
  return loadSketch(folder)
}

export async function createSketch(folder: string, kind: SketchKind): Promise<Sketch> {
  const name = basename(folder)
  assertSketchName(name)
  await mkdir(folder).catch((error: NodeJS.ErrnoException) => {
    throw error.code === 'EEXIST' ? new Error(`"${name}" already exists. Choose another name.`) : error
  })
  if (kind === 'python') await writeFile(join(folder, PYTHON_MAIN), PYTHON_TEMPLATE, { flag: 'wx' })
  else await writeFile(join(folder, `${name}.ino`), TEMPLATE, { flag: 'wx' })
  return loadSketch(folder)
}

function assertFileName(name: string): void {
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*\.[A-Za-z0-9_-]+$/.test(name)) {
    throw new Error('Use a name like sensor.cpp or notes.md, with no spaces.')
  }
}

function assertFolderName(name: string): void {
  if (!/^[A-Za-z0-9_]([A-Za-z0-9_.-]*[A-Za-z0-9_-])?$/.test(name)) throw new Error('Use a folder name like src, with no spaces.')
  if (SKIPPED_FOLDERS.has(name.toLowerCase())) throw new Error(`"${name}" is used by build tools. Choose another name.`)
}

/** True for the main file, and for the only file that can run. Without those it isn't a sketch or a Python project. */
function isNeeded(root: string, path: string, files: string[]): boolean {
  const sketches = files.filter((file) => file.endsWith('.ino'))
  if (sketches.length) return path === `${basename(root)}.ino` || (sketches.length === 1 && path === sketches[0])
  const programs = files.filter((file) => file.endsWith('.py') && !file.includes('/'))
  return path === PYTHON_MAIN || (programs.length === 1 && path === programs[0])
}

/** Accepts only files from the list, which leaves out links to places outside the sketch. */
async function listedFile(root: string, path: string): Promise<{ file: string; needed: boolean }> {
  const { files } = await listAll(root)
  if (!files.includes(path)) throw new Error(`"${path}" is no longer in the sketch.`)
  return { file: await resolveInside(root, path), needed: isNeeded(root, path, files) }
}

export const canDelete = async (root: string, path: string): Promise<boolean> => !(await listedFile(root, path)).needed

/** Renames a file inside its folder. */
export async function renameFile(root: string, path: string, name: string): Promise<Sketch> {
  assertFileName(name)
  const { file, needed } = await listedFile(root, path)
  if (needed && path === PYTHON_MAIN) throw new Error('The project runs main.py, so it has to keep that name.')
  if (needed && (path === `${basename(root)}.ino` || extname(name) !== extname(path))) {
    throw new Error('The sketch needs this file. Rename the sketch instead.')
  }
  await renameSafely(file, join(dirname(file), name))
  return loadSketch(root)
}

/** Moves a file to the Trash. */
export async function deleteFile(root: string, path: string, trash: (file: string) => Promise<void>): Promise<Sketch> {
  const { file, needed } = await listedFile(root, path)
  if (needed) throw new Error("The sketch needs this file, so it can't be deleted.")
  await trash(file)
  return loadSketch(root)
}

/** Accepts only folders from the list. An empty path is the sketch's own folder. */
async function listedFolder(root: string, path: string): Promise<string> {
  if (path === '') return root
  if (!(await listAll(root)).folders.includes(path)) throw new Error(`"${path}" is no longer in the sketch.`)
  return resolveInside(root, path)
}

const alreadyExists = (name: string) => (error: NodeJS.ErrnoException): never => {
  throw error.code === 'EEXIST' ? new Error(`"${name}" already exists. Choose another name.`) : error
}

export async function createFile(root: string, folder: string, name: string): Promise<Sketch> {
  assertFileName(name)
  await writeFile(join(await listedFolder(root, folder), name), '', { flag: 'wx' }).catch(alreadyExists(name))
  return loadSketch(root)
}

export async function createFolder(root: string, folder: string, name: string): Promise<Sketch> {
  assertFolderName(name)
  if (folder.split('/').length >= MAX_DEPTH) throw new Error('There are too many folders inside each other here.')
  await mkdir(join(await listedFolder(root, folder), name)).catch(alreadyExists(name))
  return loadSketch(root)
}

export async function renameFolder(root: string, path: string, name: string): Promise<Sketch> {
  assertFolderName(name)
  if (path === '') throw new Error('Rename the sketch instead.')
  const folder = await listedFolder(root, path)
  await renameSafely(folder, join(dirname(folder), name))
  return loadSketch(root)
}

/** False for the sketch's own folder, and for one with the sketch's only .ino file. */
export async function canDeleteFolder(root: string, path: string): Promise<boolean> {
  if (path === '') return false
  const sketches = (await listAll(root)).files.filter((file) => file.endsWith('.ino'))
  return !sketches.length || sketches.some((file) => !file.startsWith(`${path}/`))
}

/** Moves a folder and everything in it to the Trash. */
export async function deleteFolder(root: string, path: string, trash: (file: string) => Promise<void>): Promise<Sketch> {
  if (!(await canDeleteFolder(root, path))) throw new Error("The sketch needs this folder, so it can't be deleted.")
  await trash(await listedFolder(root, path))
  return loadSketch(root)
}

export async function readSketchFile(root: string, path: string): Promise<string> {
  const target = await resolveInside(root, path)
  if ((await stat(target)).size > MAX_FILE_BYTES) throw new Error(`"${path}" is too large to open.`)
  const text = await readFile(target, 'utf8')
  // Editing a picture or a program as text would damage it.
  if (text.includes('\0')) throw new Error(`"${basename(path)}" isn't a text file, so it can't be opened here.`)
  return text
}

export async function writeSketchFile(root: string, path: string, content: string): Promise<void> {
  await writeFile(await resolveInside(root, path), content, 'utf8')
}

/** The Git branch the sketch is on, a short commit ID if it isn't on a branch, or null outside Git. */
export async function gitBranch(root: string): Promise<string | null> {
  for (let folder = root; ; folder = dirname(folder)) {
    const git = join(folder, '.git')
    const info = await stat(git).catch(() => null)
    if (info) {
      try {
        // In worktrees and submodules, .git is a file that points to the real folder.
        const pointer = info.isFile() ? /^gitdir: (.+)$/m.exec(await readFile(git, 'utf8'))?.[1] : git
        if (!pointer) return null
        const head = (await readFile(join(resolve(folder, pointer.trim()), 'HEAD'), 'utf8')).trim()
        return /^ref: refs\/heads\/(.+)$/.exec(head)?.[1] ?? (/^[0-9a-f]{40,64}$/.test(head) ? head.slice(0, 7) : null)
      } catch {
        return null
      }
    }
    if (dirname(folder) === folder) return null
  }
}
