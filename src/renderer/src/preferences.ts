import { useSyncExternalStore } from 'react'
import { DEFAULT_PREFERENCES, type Preferences } from '../../shared/preferences'

// The settings, shared by every part of the interface. The main process saves them.

let current: Preferences = DEFAULT_PREFERENCES
const listeners = new Set<() => void>()

function set(next: Preferences): void {
  current = next
  listeners.forEach((listener) => listener())
}

export const preferences = (): Preferences => current
export function onPreferences(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const usePreferences = (): Preferences => useSyncExternalStore(onPreferences, preferences)

/** Call before the interface is shown, so it starts with the right settings. */
export const loadPreferences = async (): Promise<void> => set(await window.embed.preferences())

export async function changePreference<Key extends keyof Preferences>(key: Key, value: Preferences[Key]): Promise<void> {
  set(await window.embed.changePreferences({ [key]: value }))
}
