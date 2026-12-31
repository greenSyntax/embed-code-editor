import { BAUD_RATES } from './api'

/** What the person can change in Settings. */
export interface Preferences {
  theme: 'dark' | 'light' | 'system'
  fontSize: number
  tabSize: number
  wordWrap: boolean
  autoSave: boolean
  suggestions: boolean
  liveErrors: boolean
  warnings: string
  fullOutput: boolean
  baud: number
  lineEnding: string
  autoConnect: boolean
}

export const DEFAULT_PREFERENCES: Preferences = {
  theme: 'dark',
  fontSize: 14,
  tabSize: 2,
  wordWrap: false,
  autoSave: false,
  suggestions: true,
  liveErrors: true,
  warnings: 'default',
  fullOutput: false,
  baud: 9600,
  lineEnding: '\n',
  autoConnect: true
}

const YES_NO = [true, false]
/** Every value that is allowed. Anything else is refused, or ignored when it is read from the file. */
export const CHOICES: { [Key in keyof Preferences]: readonly Preferences[Key][] } = {
  theme: ['dark', 'light', 'system'],
  fontSize: [11, 12, 13, 14, 15, 16, 18, 20, 22, 24],
  tabSize: [2, 4, 8],
  wordWrap: YES_NO,
  autoSave: YES_NO,
  suggestions: YES_NO,
  liveErrors: YES_NO,
  // As arduino-cli names them.
  warnings: ['none', 'default', 'more', 'all'],
  fullOutput: YES_NO,
  baud: BAUD_RATES,
  lineEnding: ['\n', '\r', '\r\n', ''],
  autoConnect: YES_NO
}

/** Keeps only settings that exist and have an allowed value. */
export function validPreferences(value: unknown): Partial<Preferences> {
  if (typeof value !== 'object' || value === null) return {}
  return Object.fromEntries(
    Object.entries(value).filter(([key, item]) => Object.hasOwn(CHOICES, key) && (CHOICES[key as keyof Preferences] as readonly unknown[]).includes(item))
  )
}
