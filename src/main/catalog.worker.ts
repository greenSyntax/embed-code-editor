import { readFileSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import type { CatalogEntry } from './libraries'

// Reads Arduino's 60 MB library list away from the main process and keeps only what search needs.
interface Release {
  name: string
  version: string
  author?: string
  sentence?: string
  size?: number
  types?: string[]
  providesIncludes?: string[]
  dependencies?: { name: string }[]
}

const numbers = (version: string): number[] => version.split(/[^\d]+/).map(Number)
function newer(a: string, b: string): boolean {
  const [left, right] = [numbers(a), numbers(b)]
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0)
    if (difference) return difference > 0
  }
  return false
}

const { libraries } = JSON.parse(readFileSync(workerData as string, 'utf8')) as { libraries: Release[] }
const latest = new Map<string, Release>()
for (const release of libraries) {
  const known = latest.get(release.name)
  if (!known || newer(release.version, known.version)) latest.set(release.name, release)
}
// How many other libraries need each one: the best sign of popularity in the list.
const dependents = new Map<string, number>()
for (const release of latest.values()) {
  for (const { name } of release.dependencies ?? []) dependents.set(name, (dependents.get(name) ?? 0) + 1)
}
const entries: CatalogEntry[] = [...latest.values()].map((release) => ({
  name: release.name,
  version: release.version,
  author: release.author ?? '',
  sentence: release.sentence ?? '',
  size: release.size ?? 0,
  dependencies: (release.dependencies ?? []).map((item) => item.name),
  dependents: dependents.get(release.name) ?? 0,
  includes: release.providesIncludes ?? [],
  official: (release.types ?? []).some((type) => type === 'Arduino' || type === 'Recommended')
}))
parentPort!.postMessage(entries)
