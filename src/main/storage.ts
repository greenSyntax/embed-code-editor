import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { StorageUse } from '../shared/api'
import { exclusive, runCli } from './cli'
import { arduinoTools } from './tools'

/** Adds up the files in a folder. One that is missing or can't be read counts as empty. */
async function folderSize(folder: string): Promise<number> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
  let total = 0
  for (const entry of entries) {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) total += await folderSize(path)
    else total += await lstat(path).then((info) => info.size, () => 0)
  }
  return total
}

/** Board packages have many thousands of files, so each one is measured at the same time as the others. */
async function sizeOfAll(folder: string): Promise<number> {
  const names = await readdir(folder).catch(() => [])
  const sizes = await Promise.all(names.map(async (name) => {
    const path = join(folder, name)
    const info = await lstat(path).catch(() => null)
    return info?.isDirectory() ? folderSize(path) : (info?.size ?? 0)
  }))
  return sizes.reduce((sum, size) => sum + size, 0)
}

export async function storageUse(): Promise<StorageUse> {
  const { env } = arduinoTools()
  const [packages, downloads] = await Promise.all([
    sizeOfAll(join(env.ARDUINO_DIRECTORIES_DATA!, 'packages')),
    sizeOfAll(env.ARDUINO_DIRECTORIES_DOWNLOADS!)
  ])
  return { packages, downloads }
}

/** Removes files left over from installs. Nothing that is installed needs them. */
export const clearDownloads = (): Promise<StorageUse> =>
  exclusive(async () => {
    await runCli(['cache', 'clean'])
    return storageUse()
  })
