import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { Board } from '../shared/api'
import { DEFAULT_PREFERENCES, validPreferences, type Preferences } from '../shared/preferences'

interface Settings {
  board?: Board | null
  /** Options changed from the package's defaults, by board. */
  boardOptions?: Record<string, Record<string, string>>
  /** What the person changed in Settings. */
  preferences?: Partial<Preferences>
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

export const preferences = (): Preferences => ({ ...DEFAULT_PREFERENCES, ...validPreferences(settings().preferences) })

export function changePreferences(change: unknown): Preferences {
  const valid = validPreferences(change)
  if (!Object.keys(valid).length) throw new Error("That setting can't be changed to this value.")
  saveSettings({ preferences: { ...validPreferences(settings().preferences), ...valid } })
  return preferences()
}
