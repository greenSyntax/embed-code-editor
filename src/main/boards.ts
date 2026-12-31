import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  DEFAULT_BOARD, type Board, type BoardOption, type BoardPackage, type BoardsState, type ToolProgress
} from '../shared/api'
import { exclusive, runCli, runJson, runWithProgress } from './cli'
import { saveSettings, settings } from './settings'
import { arduinoTools } from './tools'

/** Offered out of the box, in this order. */
const FEATURED = ['arduino:avr', 'esp32:esp32', 'esp8266:esp8266', 'rp2040:rp2040']
/** Clearer names for packages that only call themselves "esp32" or "esp8266". */
const NAMES: Record<string, string> = { 'esp32:esp32': 'ESP32', 'esp8266:esp8266': 'ESP8266 (NodeMCU)' }
const BUILT_IN_SOURCES = [
  'https://espressif.github.io/arduino-esp32/package_esp32_index.json',
  'https://arduino.esp8266.com/stable/package_esp8266com_index.json',
  'https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json'
]

interface SearchReport {
  platforms?: {
    id: string
    maintainer?: string
    deprecated?: boolean
    installed_version?: string
    latest_version?: string
    releases?: Record<string, { name?: string; boards?: { name: string }[] }>
  }[]
}
interface BoardReport {
  boards?: {
    name: string
    fqbn: string
    is_hidden?: boolean
    platform: { metadata: { id: string; maintainer?: string }; release: { name?: string; version: string } }
  }[]
}
interface DetailsReport {
  config_options?: { option: string; option_label: string; values: { value: string; value_label: string; selected?: boolean }[] }[]
}
interface PackageIndex {
  packages?: {
    name: string
    platforms?: {
      architecture: string
      version: string
      size: string
      toolsDependencies?: { packager: string; name: string; version: string }[]
    }[]
    tools?: { name: string; version: string; systems: { host: string; size: string }[] }[]
  }[]
}

const customSources = (): string[] => settings().boardSources ?? []
const indexName = (url: string): string => new URL(url).pathname.split('/').pop() ?? ''

/** Addresses of every package list in use. */
export const boardSources = (): string[] => [...BUILT_IN_SOURCES, ...customSources()]

/** Tells arduino-cli about every board package list, built in and custom. */
export const sourceArgs = (sources = boardSources()): string[] => [
  '--additional-urls',
  sources.join(',')
]

export const currentBoard = (): Board | null =>
  settings().board === undefined ? DEFAULT_BOARD : (settings().board ?? null)

const changedOptions = (board: Board): Record<string, string> => settings().boardOptions?.[board.fqbn] ?? {}

/** Options are part of a board's address, as in esp32:esp32:esp32:FlashSize=8M,PSRAM=enabled. */
function withOptions(board: Board, options: Record<string, string>): Board {
  const list = Object.entries(options).map(([id, value]) => `${id}=${value}`)
  return list.length ? { ...board, fqbn: `${board.fqbn}:${list.join(',')}` } : board
}

/** The chosen board with its options. Everything that compiles or uploads needs this one. */
export function targetBoard(): Board | null {
  const board = currentBoard()
  return board && withOptions(board, changedOptions(board))
}

export async function boardOptions(): Promise<BoardOption[]> {
  const board = currentBoard()
  if (!board) return []
  const report = await runJson<DetailsReport>(['board', 'details', '--fqbn', board.fqbn, ...sourceArgs()])
  const changed = changedOptions(board)
  const kept: Record<string, string> = {}
  const options = (report.config_options ?? []).map(({ option, option_label, values }) => {
    const standard = (values.find((item) => item.selected) ?? values[0])?.value ?? ''
    const own = values.some((item) => item.value === changed[option]) ? changed[option] : undefined
    if (own !== undefined && own !== standard) kept[option] = own
    return {
      id: option, label: option_label, value: own ?? standard,
      values: values.map((item) => ({ value: item.value, label: item.value_label }))
    }
  })
  // An updated package can drop an option, and arduino-cli refuses to compile with one it doesn't know.
  if (JSON.stringify(kept) !== JSON.stringify(changed)) saveOptions(board, kept)
  return options
}

function saveOptions(board: Board, options: Record<string, string>): void {
  const { [board.fqbn]: _, ...others } = settings().boardOptions ?? {}
  saveSettings({ boardOptions: Object.keys(options).length ? { ...others, [board.fqbn]: options } : others })
}

export async function setBoardOption(id: string, value: string): Promise<BoardOption[]> {
  const board = currentBoard()
  const option = (await boardOptions()).find((item) => item.id === id)
  if (!board || !option?.values.some((item) => item.value === value)) throw new Error("This board doesn't have that option.")
  saveOptions(board, { ...changedOptions(board), [id]: value })
  return boardOptions()
}

/** The chosen board, set to erase all of its flash first if its package can do that, as ESP packages can. */
export async function boardToErase(): Promise<Board | null> {
  const board = currentBoard()
  if (!board) return null
  const erase = (await boardOptions()).find(
    (option) => ['wipe', 'EraseFlash'].includes(option.id) && option.values.some((item) => item.value === 'all')
  )
  return withOptions(board, { ...changedOptions(board), ...(erase && { [erase.id]: 'all' }) })
}

function hostMatches(host: string): boolean {
  if (process.platform === 'darwin') return host.includes('darwin')
  if (process.platform === 'win32') return /mingw|cygwin/.test(host)
  return host.includes('linux')
}

function toolSize(systems: { host: string; size: string }[]): number {
  const usable = systems.filter((system) => hostMatches(system.host))
  const own = process.arch === 'arm64' ? /arm64|aarch64/ : /x86_64|amd64/
  return Number((usable.find((system) => own.test(system.host)) ?? usable[0])?.size ?? 0)
}

/** Works out download sizes from the package lists. A list that can't be read is skipped. */
async function downloadSizes(): Promise<(id: string, version: string) => number | null> {
  const { env } = arduinoTools()
  const names = ['package_index.json', ...[...BUILT_IN_SOURCES, ...customSources()].map(indexName)]
  const indexes = await Promise.all(
    names.map(async (name) => {
      try {
        return JSON.parse(await readFile(join(env.ARDUINO_DIRECTORIES_DATA!, name), 'utf8')) as PackageIndex
      } catch {
        return {}
      }
    })
  )
  const packages = indexes.flatMap((index) => index.packages ?? [])
  return (id, version) => {
    const [vendor, architecture] = id.split(':')
    const release = packages
      .filter((item) => item.name === vendor)
      .flatMap((item) => item.platforms ?? [])
      .find((item) => item.architecture === architecture && item.version === version)
    if (!release) return null
    return (release.toolsDependencies ?? []).reduce((total, need) => {
      const tool = packages
        .filter((item) => item.name === need.packager)
        .flatMap((item) => item.tools ?? [])
        .find((item) => item.name === need.name && item.version === need.version)
      return total + (tool ? toolSize(tool.systems) : 0)
    }, Number(release.size))
  }
}

export async function boardsState(): Promise<BoardsState> {
  const [search, all, sizeOf] = await Promise.all([
    runJson<SearchReport>(['core', 'search', ...sourceArgs()]),
    runJson<BoardReport>(['board', 'listall', ...sourceArgs()]),
    downloadSizes()
  ])
  const packages = new Map<string, BoardPackage>()
  for (const item of search.platforms ?? []) {
    if (item.deprecated && !item.installed_version) continue
    const latest = item.latest_version ?? ''
    const release = item.releases?.[latest]
    packages.set(item.id, {
      id: item.id,
      name: NAMES[item.id] ?? release?.name ?? item.id,
      maintainer: item.maintainer ?? '',
      installed: item.installed_version || null,
      latest,
      downloadBytes: item.installed_version ? null : sizeOf(item.id, latest),
      featured: FEATURED.includes(item.id),
      boardNames: (release?.boards ?? []).map((board) => board.name),
      boards: []
    })
  }
  for (const { name, fqbn, is_hidden, platform } of all.boards ?? []) {
    if (is_hidden) continue
    const { id, maintainer } = platform.metadata
    let item = packages.get(id)
    if (!item) {
      // Installed by hand, so no package list mentions it.
      const { version } = platform.release
      item = {
        id, name: platform.release.name ?? id, maintainer: maintainer ?? '', installed: version, latest: version,
        downloadBytes: null, featured: false, boardNames: [], boards: []
      }
      packages.set(id, item)
    }
    item.boards.push({ name, fqbn })
  }
  const rank = (item: BoardPackage): number => (item.featured ? FEATURED.indexOf(item.id) : FEATURED.length)
  const sorted = [...packages.values()].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
  for (const item of sorted) item.boards.sort((a, b) => a.name.localeCompare(b.name))

  const chosen = currentBoard()
  const available = sorted.some((item) => item.boards.some((board) => board.fqbn === chosen?.fqbn))
  const { env } = arduinoTools()
  return {
    board: available ? chosen : null,
    packages: sorted,
    sources: customSources(),
    needsRefresh: ['package_index.json', ...BUILT_IN_SOURCES.map(indexName)].some(
      (name) => !existsSync(join(env.ARDUINO_DIRECTORIES_DATA!, name))
    )
  }
}

export const refreshBoards = (): Promise<BoardsState> =>
  exclusive(async () => {
    await runCli(['core', 'update-index', ...sourceArgs()]).catch(() => {
      throw new Error("Some board package lists couldn't be updated. Check your internet connection.")
    })
    return boardsState()
  })

/** A board from an installed package, or null if its package isn't installed. */
export async function findBoard(fqbn: string): Promise<Board | null> {
  const { boards } = await runJson<BoardReport>(['board', 'listall', ...sourceArgs()])
  const found = boards?.find((board) => board.fqbn === fqbn)
  return found ? { name: found.name, fqbn } : null
}

export function chooseBoard(board: Board): void {
  if (!/^[\w.-]+:[\w.-]+:[\w.-]+$/.test(board.fqbn)) throw new Error('That board is not valid.')
  saveSettings({ board: { name: board.name, fqbn: board.fqbn } })
}

function assertPackageId(id: string): void {
  if (!/^\w[\w.-]*:\w[\w.-]*$/.test(id)) throw new Error('That board package is not valid.')
}

export const installPackage = (id: string, report: (progress: ToolProgress) => void): Promise<BoardsState> =>
  exclusive(async () => {
    assertPackageId(id)
    await runWithProgress(['core', 'install', id, ...sourceArgs()], report)
    // Drops options that the new version no longer has.
    if (currentBoard()?.fqbn.startsWith(`${id}:`)) await boardOptions().catch(() => {})
    return boardsState()
  })

export const removePackage = (id: string): Promise<BoardsState> =>
  exclusive(async () => {
    assertPackageId(id)
    await runCli(['core', 'uninstall', id, ...sourceArgs()])
    if (currentBoard()?.fqbn.startsWith(`${id}:`)) saveSettings({ board: null })
    return boardsState()
  })

export const addSource = (text: string): Promise<BoardsState> =>
  exclusive(async () => {
    const url = URL.canParse(text.trim()) ? new URL(text.trim()) : null
    const local = url?.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
    if (!url || (url.protocol !== 'https:' && !local) || url.username || url.href.includes(',')) {
      throw new Error('Enter a full address that starts with https://')
    }
    // arduino-cli stores each list under its file name, so two lists can't share one.
    const name = indexName(url.href)
    if (!/^package_.+_index\.json$/.test(name)) {
      throw new Error('The address should end with a file name like package_vendor_index.json')
    }
    if ([...BUILT_IN_SOURCES, ...customSources()].some((source) => indexName(source) === name)) {
      throw new Error(`A board package list named ${name} is already added.`)
    }
    await runCli(['core', 'update-index', ...sourceArgs([url.href])]).catch(() => {
      throw new Error("That address didn't return a board package list. Check it and your connection.")
    })
    saveSettings({ boardSources: [...customSources(), url.href] })
    return boardsState()
  })

export const removeSource = (url: string): Promise<BoardsState> =>
  exclusive(async () => {
    saveSettings({ boardSources: customSources().filter((source) => source !== url) })
    return boardsState()
  })
