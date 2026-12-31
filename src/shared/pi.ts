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
}
