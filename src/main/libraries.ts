import { existsSync } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { shell } from 'electron'
import type { CatalogLibrary, InstalledLibrary, LibrariesState, ToolProgress } from '../shared/api'
import createCatalogWorker from './catalog.worker?nodeWorker'
import { exclusive, runCli, runJson, runWithProgress } from './cli'
import { arduinoTools } from './tools'

export interface CatalogEntry extends CatalogLibrary {
  includes: string[]
  official: boolean
  /** Number of other libraries that need this one. */
  dependents: number
}

interface ListReport {
  installed_libraries?: {
    library: {
      name: string
      version?: string
      author?: string
      sentence?: string
      install_dir: string
      location?: string
      provides_includes?: string[]
    }
  }[]
}

const MAX_RESULTS = 50

let catalog: { key: string; entries: Promise<CatalogEntry[]> } | null = null

const catalogFile = (): string => join(arduinoTools().env.ARDUINO_DIRECTORIES_DATA!, 'library_index.json')

async function loadCatalog(): Promise<CatalogEntry[]> {
  const file = catalogFile()
  if (!existsSync(file)) return []
  const { mtimeMs, size } = await stat(file)
  const key = `${mtimeMs}:${size}`
  if (catalog?.key !== key) {
    const entries = new Promise<CatalogEntry[]>((resolve, reject) => {
      const worker = createCatalogWorker({ workerData: file })
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', () => reject(new Error("The library list couldn't be read.")))
    })
    const loaded = { key, entries }
    catalog = loaded
    // Allow another try if the file was unreadable.
    entries.catch(() => {
      if (catalog === loaded) catalog = null
    })
  }
  return catalog!.entries
}

const installedReport = async (): Promise<NonNullable<ListReport['installed_libraries']>> =>
  (await runJson<ListReport>(['lib', 'list'])).installed_libraries ?? []

export async function librariesState(): Promise<LibrariesState> {
  const [items, entries] = await Promise.all([installedReport(), loadCatalog()])
  const latest = new Map(entries.map((entry) => [entry.name, entry.version]))
  const updates = new Set(
    items.length
      ? ((await runJson<ListReport>(['lib', 'list', '--updatable'])).installed_libraries ?? []).map((item) => item.library.name)
      : []
  )
  const installed = items.map(({ library }): InstalledLibrary => ({
    name: library.name,
    version: library.version ?? '',
    author: library.author ?? '',
    sentence: library.sentence ?? '',
    includes: library.provides_includes ?? [],
    update: updates.has(library.name) ? (latest.get(library.name) ?? null) : null
  }))
  installed.sort((a, b) => a.name.localeCompare(b.name))
  return { installed, catalogSize: entries.length, needsRefresh: !existsSync(catalogFile()) }
}

/** Treats Adafruit_SSD1306 and "Adafruit SSD1306" as the same text. */
const plain = (text: string): string => text.toLowerCase().replace(/[\s_-]+/g, ' ').trim()

/** Lower is better. Returns null when some word isn't found anywhere. */
export function rankLibrary(entry: CatalogEntry, query: string): number | null {
  const text = plain(query)
  const words = text.split(' ')
  const name = plain(entry.name)
  const everything = plain(`${name} ${entry.sentence} ${entry.author} ${entry.includes.join(' ')}`)
  if (!words.every((word) => everything.includes(word))) return null
  const nameWords = name.split(/[^a-z0-9]+/)
  if (name === text) return -10
  let rank = 6
  if (nameWords.includes(text) || name.startsWith(`${text} `)) rank = name.startsWith(text) ? 1 : 2
  else if (entry.includes.some((header) => plain(header) === `${text}.h`)) rank = 2
  else if (name.startsWith(text)) rank = 3
  else if (words.every((word) => name.includes(word))) rank = 4
  return rank - (entry.official ? 0.5 : 0) - Math.log2(1 + entry.dependents) * 0.4
}

export async function searchLibraries(query: string): Promise<CatalogLibrary[]> {
  const text = query.trim().slice(0, 100)
  if (!text) return []
  return (await loadCatalog())
    .map((entry) => ({ entry, rank: rankLibrary(entry, text) }))
    .filter((item): item is { entry: CatalogEntry; rank: number } => item.rank !== null)
    .sort((a, b) => a.rank - b.rank || a.entry.name.length - b.entry.name.length || a.entry.name.localeCompare(b.entry.name))
    .slice(0, MAX_RESULTS)
    .map(({ entry: { includes: _includes, official: _official, dependents: _dependents, ...library } }) => library)
}

export const refreshLibraries = (): Promise<LibrariesState> =>
  exclusive(async () => {
    await runCli(['lib', 'update-index']).catch(() => {
      throw new Error("The library list couldn't be updated. Check your internet connection.")
    })
    return librariesState()
  })

export const installLibrary = (name: string, report: (progress: ToolProgress) => void): Promise<LibrariesState> =>
  exclusive(async () => {
    // Only names from the catalog reach the command line.
    if (!(await loadCatalog()).some((entry) => entry.name === name)) throw new Error(`"${name}" isn't in the library list.`)
    await runWithProgress(['lib', 'install', '--', name], report)
    return librariesState()
  })

export const importLibrary = (zip: string, report: (progress: ToolProgress) => void): Promise<LibrariesState> =>
  exclusive(async () => {
    // arduino-cli blocks ZIP files unless asked; the person has just picked this one.
    await runWithProgress(['lib', 'install', '--zip-path', zip], report, { ARDUINO_LIBRARY_ENABLE_UNSAFE_INSTALL: 'true' })
    return librariesState()
  })

export const removeLibrary = (name: string): Promise<LibrariesState> =>
  exclusive(async () => {
    const found = (await installedReport()).find((item) => item.library.name === name)?.library
    if (!found) throw new Error(`"${name}" isn't installed.`)
    const folder = join(arduinoTools().env.ARDUINO_DIRECTORIES_USER!, 'libraries')
    // "arduino-cli lib uninstall" skips imported libraries, so remove the folder directly.
    if ((await realpath(dirname(found.install_dir))) !== (await realpath(folder))) {
      throw new Error(`"${name}" is part of a board package and can't be removed here.`)
    }
    await shell.trashItem(found.install_dir)
    return librariesState()
  })
