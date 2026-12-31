export interface GitFile {
  /** From the sketch's folder. */
  path: string
  change: 'changed' | 'added' | 'deleted' | 'renamed' | 'conflict'
  /** False for a new file Git doesn't know yet. */
  tracked: boolean
}

export interface GitState {
  /** `missing` when this computer has no Git, `none` when the folder doesn't use it. */
  status: 'missing' | 'none' | 'ready'
  /** The sketch's folder. */
  folder: string
  /** The folder of the repository, when the sketch is only a part of it. */
  partOf: string | null
  /** Null when no branch is checked out. */
  branch: string | null
  hasCommits: boolean
  /** The address commits are pushed to, without any password in it. */
  remote: string | null
  /** Commits waiting to be pushed, and to be pulled as of the last check. */
  ahead: number
  behind: number
  files: GitFile[]
  /** How many more files there are than the list shows. */
  more: number
  /** Whether Git knows the name and email to put on commits. */
  hasAuthor: boolean
  /** A merge or similar that was started elsewhere and isn't finished. */
  merging: boolean
}

/** What to call the place an address leads to. */
export const serviceName = (remote: string): string => {
  const host = /^(?:[a-z+]+:\/\/)?(?:[^@/]*@)?([^/:]+)/i.exec(remote)?.[1] ?? ''
  return host.toLowerCase() === 'github.com' ? 'GitHub' : host || 'the remote'
}
