import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { Board } from '../shared/api'

interface Settings {
  board?: Board | null
  /** Options changed from the package's defaults, by board. */
  boardOptions?: Record<string, Record<string, string>>
  /** Board package addresses added by the person, on top of the built-in ones. */
  boardSources?: string[]
}

const file = (): string => join(app.getPath('userData'), 'settings.json')
let cache: Settings | null = null

export function settings(): Settings {
  if (!cache) {
    try {
      cache = JSON.parse(readFileSync(file(), 'utf8')) as Settings
    } catch {
      cache = {}
    }
  }
  return cache
}

export function saveSettings(change: Settings): void {
  cache = { ...settings(), ...change }
  writeFileSync(file(), JSON.stringify(cache, null, 2))
}
