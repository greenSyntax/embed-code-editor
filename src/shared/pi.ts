/** A Raspberry Pi that runs Linux, reached over the network. Not a Pico, which is a board. */
export interface Pi {
  id: string
  host: string
  user: string
  /** Its model, such as Raspberry Pi Zero W Rev 1.1. */
  name: string
}

export interface PisState {
  pis: Pi[]
  /** The ID of the one that runs programs, or null. */
  chosen: string | null
  /** The ID of the one the app is connected to now, or null. */
  online: string | null
}

/** A file or folder on a Raspberry Pi. */
export interface PiFile {
  name: string
  folder: boolean
}

/** Tabs name a file on a Pi like this, so it can't be mixed up with one in the sketch. */
export const piTab = (id: string, path: string): string => `pi:${id}/${path}`
export function fromPiTab(tab: string): { id: string; path: string } | null {
  const [, id, path] = /^pi:([^/]+)\/(.+)$/.exec(tab) ?? []
  return id && path ? { id, path } : null
}
