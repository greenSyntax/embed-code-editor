import type { Client, SFTPWrapper, Stats } from 'ssh2'
import type { PiFile } from '../shared/pi'
import { connectSaved, isFinal, setOnline } from './pi'

// Shows and changes the files in a Raspberry Pi's home folder, over SFTP.
// Paths are relative to that folder. Hidden files, such as sign-in keys, are left out.

const MAX_FILE_BYTES = 5 * 1024 * 1024
const MAX_LISTED = 2000
const ANSWER_LIMIT = 20_000
/** How long to wait before connecting again by itself. */
const RETRY_AFTER = 15_000
const NO_SUCH_FILE = 2
const NOT_ALLOWED = 3

interface Connection { id: string; ready: Promise<Client>; sftp?: Promise<SFTPWrapper>; close: () => void }
let connection: Connection | null = null
/** The Pi to stay connected to, so the app can show whether it can be reached. */
let kept: string | null = null
let retry: NodeJS.Timeout | undefined

function disconnect(): void {
  const old = connection
  connection = null
  setOnline(null)
  old?.close()
}

/** Stays connected to this Pi until another one is given. Null ends the connection. */
export function keepPi(id: string | null): void {
  clearTimeout(retry)
  kept = id
  if (connection?.id !== id) disconnect()
  if (id) connected(id).ready.catch(() => {})
}

function lost(mine: Connection, error?: Error): void {
  if (connection !== mine) return
  disconnect()
  clearTimeout(retry)
  if (kept && !(error && isFinal(error))) retry = setTimeout(() => keepPi(kept), RETRY_AFTER)
}

function connected(id: string): Connection {
  if (connection?.id === id) return connection
  disconnect()
  let closed = false
  let end = (): void => {}
  const mine: Connection = {
    id,
    close: () => { closed = true; end() },
    ready: connectSaved(id).then(({ client }) => {
      end = () => client.end()
      client.once('close', () => lost(mine))
      if (closed) end()
      else setOnline(id)
      return client
    })
  }
  mine.ready.catch((error: Error) => lost(mine, error))
  connection = mine
  return mine
}

type Done<T> = (error: Error | null | undefined, value?: T) => void

/** Runs one request, and says what went wrong in plain words. */
async function request<T = void>(id: string, name: string, work: (sftp: SFTPWrapper, done: Done<T>) => void): Promise<T> {
  const mine = connected(id)
  const client = await mine.ready
  mine.sftp ??= new Promise((resolve, reject) => client.sftp((error, opened) => (error ? reject(error) : resolve(opened))))
  const sftp = await mine.sftp
  let timer: NodeJS.Timeout | undefined
  try {
    return await new Promise<T>((resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error('timeout'))
        lost(mine)
      }, ANSWER_LIMIT)
      work(sftp, (error, value) => (error ? reject(error) : resolve(value as T)))
    })
  } catch (error) {
    const { code } = error as { code?: unknown }
    if (code === NO_SUCH_FILE) throw Object.assign(new Error(`${name} is no longer on the Raspberry Pi.`), { code })
    if (code === NOT_ALLOWED) throw new Error(`The Raspberry Pi doesn't allow that for ${name}.`)
    if (connection !== mine) throw new Error('The connection to the Raspberry Pi was lost. Try again.')
    throw error
  } finally {
    clearTimeout(timer)
  }
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1) || 'The home folder'

function checkPath(path: string): string {
  if (path !== '' && path.split('/').some((part) => !part || part.startsWith('.') || /[\0-\x1f]/.test(part))) {
    throw new Error('That place on the Raspberry Pi is not available here.')
  }
  // "." is the home folder, where SFTP starts.
  return path || '.'
}

function checkName(name: string): string {
  if (!name || name.startsWith('.') || /[/\0-\x1f]/.test(name) || Buffer.byteLength(name) > 255) {
    throw new Error("Use a name without slashes that doesn't start with a dot.")
  }
  return name
}

const join = (folder: string, name: string): string => (folder ? `${folder}/${name}` : name)
const statOf = (id: string, path: string): Promise<Stats> => request<Stats>(id, nameOf(path), (sftp, done) => sftp.stat(checkPath(path), done))

async function assertFree(id: string, path: string): Promise<void> {
  const found = await request<Stats>(id, nameOf(path), (sftp, done) => sftp.lstat(path, done)).catch((error: { code?: unknown }) => {
    if (error.code === NO_SUCH_FILE) return null
    throw error
  })
  if (found) throw new Error(`"${nameOf(path)}" already exists. Choose another name.`)
}

export async function listPiFiles(id: string, folder: string): Promise<PiFile[]> {
  const place = checkPath(folder)
  const found = await request<{ filename: string; attrs: Stats }[]>(id, nameOf(folder), (sftp, done) => sftp.readdir(place, done))
  const shown = found.filter(({ filename }) => !filename.startsWith('.')).slice(0, MAX_LISTED)
  const files = await Promise.all(shown.map(async ({ filename, attrs }): Promise<PiFile> => ({
    name: filename,
    // A link can lead to a folder, or nowhere.
    folder: attrs.isSymbolicLink() ? await statOf(id, join(folder, filename)).then((target) => target.isDirectory(), () => false) : attrs.isDirectory()
  })))
  return files.sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name))
}

export async function readPiFile(id: string, path: string): Promise<string> {
  const info = await statOf(id, path)
  if (!info.isFile()) throw new Error(`${nameOf(path)} isn't a file that can be opened.`)
  if (info.size > MAX_FILE_BYTES) throw new Error(`${nameOf(path)} is too large to open.`)
  const data = await request<Buffer>(id, nameOf(path), (sftp, done) => sftp.readFile(checkPath(path), done))
  const text = data.toString('utf8')
  // Saving a picture, or text in another encoding, would damage it.
  if (text.includes('\0') || !Buffer.from(text, 'utf8').equals(data)) throw new Error(`"${nameOf(path)}" isn't a text file, so it can't be opened here.`)
  return text
}

export const writePiFile = (id: string, path: string, text: string): Promise<void> =>
  request(id, nameOf(path), (sftp, done) => sftp.writeFile(checkPath(path), text, 'utf8', done))

export async function createPiFile(id: string, folder: string, name: string, kind: 'file' | 'folder'): Promise<void> {
  checkPath(folder)
  const path = join(folder, checkName(name))
  await assertFree(id, path)
  if (kind === 'folder') return request(id, name, (sftp, done) => sftp.mkdir(path, done))
  // "wx" never replaces a file.
  return request(id, name, (sftp, done) => sftp.writeFile(path, '', { flag: 'wx' }, done))
}

export async function renamePiFile(id: string, path: string, name: string): Promise<void> {
  if (!path) throw new Error("The home folder can't be renamed.")
  checkPath(path)
  const after = path.slice(0, -nameOf(path).length) + checkName(name)
  await assertFree(id, after)
  await request(id, nameOf(path), (sftp, done) => sftp.rename(path, after, done))
}

/** Deletes a file, a link or an empty folder. A Raspberry Pi has no Trash here, so nothing larger. */
export async function deletePiFile(id: string, path: string): Promise<void> {
  if (!path) throw new Error("The home folder can't be deleted.")
  const place = checkPath(path)
  const info = await request<Stats>(id, nameOf(path), (sftp, done) => sftp.lstat(place, done))
  if (!info.isDirectory()) return request(id, nameOf(path), (sftp, done) => sftp.unlink(place, done))
  const inside = await request<{ filename: string }[]>(id, nameOf(path), (sftp, done) => sftp.readdir(place, done))
  if (inside.some(({ filename }) => filename !== '.' && filename !== '..')) throw new Error(`${nameOf(path)} isn't empty. Delete what is in it first, including hidden files.`)
  return request(id, nameOf(path), (sftp, done) => sftp.rmdir(place, done))
}
