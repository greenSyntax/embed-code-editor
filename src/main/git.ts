import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { open, stat, writeFile } from 'node:fs/promises'
import { basename, delimiter, join } from 'node:path'
import { app } from 'electron'
import { serviceName, type GitFile, type GitState } from '../shared/git'
import { stopTree } from './processes'

// Uses the Git and the sign-ins already on this computer. It never forces a push and never discards changes.

const MAX_SHOWN = 500
const MAX_OUTPUT = 20 * 1024 * 1024
/** GitHub refuses larger files. */
const MAX_PUSHED = 100 * 1024 * 1024
const READ_LIMIT = 20_000

const IGNORED = `# Files that are made again or belong to one computer
build/
__pycache__/
venv/
.DS_Store

# Often holds passwords
.env
`

interface Result { code: number | null; out: string; err: string }

const running = new Set<number>()
let stops = 0

/** Stops Git and what it started, such as a push that waits for the network. */
export function stopGit(): void {
  stops++
  for (const pid of running) stopTree(pid)
}

function environment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  // Values such as GIT_DIR would point Git at another repository.
  for (const [name, value] of Object.entries(process.env)) {
    if (!/^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX|COMMON_DIR|OBJECT_DIRECTORY|NAMESPACE)$/i.test(name)) env[name] = value
  }
  // An app opened from the Finder doesn't get the folders where sign-in helpers are.
  const path = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH'
  if (process.platform !== 'win32') env[path] = [env[path], '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'].filter(Boolean).join(delimiter)
  // Nobody can answer a question asked here, so Git must fail instead of waiting.
  return { ...env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no' }
}

async function start(program: string, args: string[], cwd: string, input?: string, limit?: number): Promise<Result> {
  const before = stops
  // In a session of its own, SSH can't ask for a password in the terminal the app was started from.
  const child = spawn(program, args, { cwd, env: environment(), windowsHide: true, detached: process.platform !== 'win32' })
  if (child.pid) running.add(child.pid)
  let out = ''
  let err = ''
  child.stdout.setEncoding('utf8').on('data', (text: string) => { if (out.length < MAX_OUTPUT) out += text })
  child.stderr.setEncoding('utf8').on('data', (text: string) => { if (err.length < MAX_OUTPUT) err += text })
  // Git may finish without reading its input.
  child.stdin.on('error', () => {})
  child.stdin.end(input ?? '')
  const timer = limit && setTimeout(() => { if (child.pid) stopTree(child.pid) }, limit)
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    if (stops !== before) throw new Error('Cancelled.')
    return { code, out, err }
  } finally {
    clearTimeout(timer)
    if (child.pid) running.delete(child.pid)
  }
}

let found: string | null = null
async function findGit(): Promise<string | null> {
  if (found) return found
  // Tests use this to act as a computer without Git.
  const chosen = !app.isPackaged && process.env['EMBED_GIT']
  if (chosen) return existsSync(chosen) ? chosen : null
  const name = process.platform === 'win32' ? 'git.exe' : 'git'
  const env = environment()
  const folders = (env['PATH'] ?? env['Path'] ?? '').split(delimiter).filter(Boolean)
  for (const program of folders.map((folder) => join(folder, name))) {
    if (!existsSync(program)) continue
    // Without Apple's tools, this one only opens a window that offers to install them.
    if (process.platform === 'darwin' && program === '/usr/bin/git') {
      const tools = await start('/usr/bin/xcode-select', ['-p'], '/', undefined, READ_LIMIT)
      if (tools.code !== 0) continue
    }
    return (found = program)
  }
  return null
}

const NO_GIT = 'Install Git first.'

async function git(folder: string, args: string[], input?: string, limit?: number): Promise<Result> {
  const program = await findGit()
  if (!program) throw new Error(NO_GIT)
  // A project from someone else can name a program for Git to run whenever it lists files.
  return start(program, ['-c', 'core.fsmonitor=false', ...args], folder, input, limit)
}

/** Puts Git's own words into ones that say what to do next. */
function explain(err: string, remote: string | null = null): string {
  const service = remote ? serviceName(remote) : 'GitHub'
  const has = (pattern: RegExp): boolean => pattern.test(err)
  if (has(/GH001|exceeds .*file size limit/i)) return `${service} refused a file over 100 MB. Take it out of your commits, then push again.`
  if (has(/GH006|GH013|protected branch|rule violations/i)) return `${service} protects this branch, so you can't push to it directly.`
  if (has(/\(fetch first\)|non-fast-forward|\(stale info\)/i)) return `${service} has newer commits. Pull them first.`
  if (has(/Host key verification failed/i)) return `This computer hasn't connected to ${service} before. Run "git fetch" in the Terminal once and check its fingerprint.`
  if (has(/Permission denied \(|could not read (Username|Password)|Authentication failed|terminal prompts disabled|Invalid username or/i)) {
    return `${service} didn't accept this computer. Sign in to it with Git first, for example with "gh auth login" in the Terminal.`
  }
  if (has(/denied to|error: 403/i)) return `Your account can't push to this repository on ${service}. Check the address.`
  if (has(/Repository not found|does not appear to be a git repository|not found/i) && remote) return `Can't find that repository on ${service}. Check the address, and that your account can open it.`
  if (has(/Could not resolve host|Could not resolve hostname|Network is unreachable|Connection (timed out|refused)|Failed to connect/i)) return `Can't reach ${service}. Check your internet connection.`
  if (has(/would be overwritten/i)) return 'The new commits change files you have also changed. Commit your changes first.'
  if (has(/Not possible to fast-forward|Diverging branches/i)) return `You and ${service} both have new commits. Run "git pull --no-rebase" in the Terminal to join them.`
  if (has(/index\.lock/)) return 'Another program is using Git in this folder. Try again in a moment.'
  if (has(/dubious ownership/i)) return 'This folder belongs to another user of this computer, so Git won\'t use it.'
  const lines = err.split('\n').map((line) => line.trim()).filter((line) => line && !/^(hint|warning):/.test(line))
  return lines.slice(-4).join(' ').slice(0, 400) || 'Git stopped without saying why.'
}

async function must(folder: string, args: string[], input?: string, remote: string | null = null): Promise<string> {
  const { code, out, err } = await git(folder, args, input)
  if (code !== 0) throw new Error(explain(err || out, remote))
  return out
}

const config = async (folder: string, name: string): Promise<string | null> => {
  const { code, out } = await git(folder, ['config', '--get', name], undefined, READ_LIMIT)
  return code === 0 ? out.replace(/\n$/, '') : null
}

interface Entry extends GitFile {
  /** From the repository's folder, as Git names it. */
  full: string
  /** The name before a rename. */
  from: string | null
}

interface Status {
  top: string
  prefix: string
  branch: string | null
  hasCommits: boolean
  counts: { ahead: number; behind: number } | null
  entries: Entry[]
}

/** Null when the folder isn't in a repository. */
async function readStatus(root: string): Promise<Status | null> {
  const place = await git(root, ['rev-parse', '--show-toplevel', '--show-prefix'], undefined, READ_LIMIT)
  if (place.code !== 0) {
    if (/not a git repository/i.test(place.err)) return null
    throw new Error(explain(place.err))
  }
  const [top = root, prefix = ''] = place.out.split('\n')
  // Without optional locks, looking changes nothing and can't get in the way of Git in the Terminal.
  const { code, out, err } = await git(root, ['--no-optional-locks', 'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--', '.'], undefined, READ_LIMIT)
  if (code !== 0) throw new Error(explain(err))
  const status: Status = { top, prefix, branch: null, hasCommits: true, counts: null, entries: [] }
  const add = (full: string, change: GitFile['change'], tracked: boolean, from: string | null = null): void => {
    if (full.startsWith(prefix)) status.entries.push({ path: full.slice(prefix.length), full, change, tracked, from })
  }
  const parts = out.split('\0')
  for (let at = 0; at < parts.length; at++) {
    const line = parts[at]!
    if (line === '# branch.oid (initial)') status.hasCommits = false
    else if (line.startsWith('# branch.head ')) {
      const name = line.slice(14)
      status.branch = name === '(detached)' ? null : name
    } else if (line.startsWith('# branch.ab ')) {
      const [ahead, behind] = line.slice(12).split(' ').map((count) => Math.abs(Number(count)))
      status.counts = { ahead: ahead!, behind: behind! }
    } else if (line.startsWith('? ')) {
      // A folder here is another repository, which can't be committed as files.
      if (!line.endsWith('/')) add(line.slice(2), 'added', false)
    } else if (/^[12u] /.test(line)) {
      const [kind, code] = line.split(' ', 2) as [string, string]
      const path = line.split(' ').slice(kind === '1' ? 8 : kind === '2' ? 9 : 10).join(' ')
      const from = kind === '2' ? parts[++at]! : null
      add(path, kind === 'u' ? 'conflict' : code.includes('D') ? 'deleted' : kind === '2' ? 'renamed' : code.includes('A') ? 'added' : 'changed', true, from)
    }
  }
  // A file removed from Git and then made again is listed twice.
  const tracked = new Map(status.entries.filter((entry) => entry.tracked).map((entry) => [entry.full, entry]))
  status.entries = status.entries.filter((entry) => {
    const twin = entry.tracked ? undefined : tracked.get(entry.full)
    if (twin) Object.assign(twin, { change: 'changed', tracked: false })
    return !twin
  })
  return status
}

interface Remote {
  name: string
  url: string
  /** The branch there that this one follows. */
  follows: string | null
  /** Whether the branch follows any remote yet. */
  linked: boolean
}

/** Where the branch is pushed, or pulled from, or null without an address. The two differ for some forks. */
async function findRemote(root: string, branch: string | null, pulling = false): Promise<Remote | null> {
  const names = (await must(root, ['remote'])).split('\n').filter(Boolean)
  const own = branch && await config(root, `branch.${branch}.remote`)
  const push = pulling ? null : (branch && await config(root, `branch.${branch}.pushRemote`)) ?? await config(root, 'remote.pushDefault')
  const name = [push, own, 'origin', names[0]].find((item) => item && names.includes(item))
  if (!name) return null
  const url = await config(root, `remote.${name}.url`)
  if (!url) return null
  const merge = name === own ? await config(root, `branch.${branch}.merge`) : null
  return { name, url, follows: merge?.replace(/^refs\/heads\//, '') ?? null, linked: Boolean(own) }
}

/** An address may hold a password or token, which must not reach the interface. */
const withoutPassword = (url: string): string => url.replace(/^([a-z+]+:\/\/)[^@/]*@/i, (whole, scheme: string) => (/^ssh/i.test(scheme) ? whole.replace(/:[^:@/]*@$/, '@') : scheme))

async function isMerging(root: string): Promise<boolean> {
  const folder = (await must(root, ['rev-parse', '--absolute-git-dir'])).trim()
  return ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'].some((name) => existsSync(join(folder, name)))
}

export async function gitState(root: string): Promise<GitState> {
  const empty: GitState = {
    status: 'missing', folder: root, partOf: null, branch: null, hasCommits: false, remote: null,
    ahead: 0, behind: 0, files: [], more: 0, hasAuthor: true, merging: false
  }
  if (!(await findGit())) return empty
  const status = await readStatus(root)
  if (!status) return { ...empty, status: 'none' }
  const remote = await findRemote(root, status.branch)
  let { ahead, behind } = status.counts ?? { ahead: 0, behind: 0 }
  if (!status.counts && remote && status.hasCommits) {
    // Nothing was pushed from this branch yet.
    ahead = Number(await must(root, ['rev-list', '--count', 'HEAD', '--not', `--remotes=${remote.name}`]))
  }
  // Otherwise Git makes up an email from the name of the computer.
  const author = await git(root, ['-c', 'user.useConfigOnly=true', 'var', 'GIT_AUTHOR_IDENT'], undefined, READ_LIMIT)
  const files = status.entries.map(({ path, change, tracked }) => ({ path, change, tracked }))
    .sort((a, b) => Number(b.tracked) - Number(a.tracked) || a.path.localeCompare(b.path))
  return {
    status: 'ready', folder: root, partOf: status.prefix ? status.top : null, branch: status.branch, hasCommits: status.hasCommits,
    remote: remote && withoutPassword(remote.url), ahead, behind, files: files.slice(0, MAX_SHOWN), more: Math.max(0, files.length - MAX_SHOWN),
    hasAuthor: author.code === 0, merging: await isMerging(root)
  }
}

function checkAddress(text: string): string {
  const address = text.trim()
  if (/^https?:\/\/[^/]*@/i.test(address)) throw new Error('Leave the user name and password out of the address.')
  const web = /^https:\/\/[A-Za-z0-9.-]+(:\d+)?\/[^\s?#]+$/i
  const ssh = /^(ssh:\/\/)?[A-Za-z0-9_][A-Za-z0-9_.-]*@[A-Za-z0-9][A-Za-z0-9.-]*[:/][^\s-][^\s]*$/i
  if (!web.test(address) && !ssh.test(address)) throw new Error('Use an address like https://github.com/you/project.git')
  return address
}

/** Starts using Git in the folder. The address can be added later. */
export async function setUpGit(root: string, address: string): Promise<GitState> {
  const url = address.trim() ? checkAddress(address) : null
  if (await readStatus(root)) throw new Error('This folder already uses Git.')
  const branch = await config(root, 'init.defaultBranch')
  await must(root, ['init', '--quiet'])
  if (!branch) await must(root, ['symbolic-ref', 'HEAD', 'refs/heads/main'])
  await writeFile(join(root, '.gitignore'), IGNORED, { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error
  })
  if (url) await must(root, ['remote', 'add', 'origin', url])
  return gitState(root)
}

export async function setGitRemote(root: string, address: string): Promise<GitState> {
  const url = checkAddress(address)
  const status = await readStatus(root)
  const remote = await findRemote(root, status?.branch ?? null)
  await must(root, remote ? ['remote', 'set-url', remote.name, url] : ['remote', 'add', 'origin', url])
  return gitState(root)
}

/** Saves the name and email for every project, as Git itself suggests. */
export async function setGitAuthor(root: string, name: string, email: string): Promise<GitState> {
  const [who, mail] = [name.trim(), email.trim()]
  if (!who || who.length > 200 || /^-|[<>\p{Cc}]/u.test(who)) throw new Error('Type your name.')
  if (mail.length > 200 || !/^[^\s@<>-][^\s@<>]*@[^\s@<>]+$/.test(mail)) throw new Error('Type an email address, such as you@example.com.')
  await must(root, ['config', '--global', 'user.name', who])
  await must(root, ['config', '--global', 'user.email', mail])
  return gitState(root)
}

const SECRET_NAME = /^(\.env(\..+)?|(arduino_)?secrets?\.(h|py|json|ya?ml|toml)|credentials(\.json)?|id_(rsa|dsa|ecdsa|ed25519)|.+\.(pem|key|p12|pfx|jks|keystore))$/i
const SECRET_TEXT = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bgh[pousr]_[A-Za-z0-9]{36}|\bgithub_pat_[A-Za-z0-9_]{40}|\bAKIA[A-Z0-9]{16}\b/

/** What to ask about before new files become part of the history, where they are hard to take out again. */
async function findRisks(top: string, entries: Entry[]): Promise<{ secret: string[]; large: string[] }> {
  const secret: string[] = []
  const large: string[] = []
  for (const { full, path, change } of entries) {
    if (change === 'deleted') continue
    const info = await stat(join(top, full)).catch(() => null)
    if (!info?.isFile()) continue
    if (info.size > MAX_PUSHED) large.push(path)
    if (change !== 'added') continue
    if (SECRET_NAME.test(basename(path)) && !/\.(example|sample|template)$/i.test(path)) secret.push(path)
    else {
      const file = await open(join(top, full))
      try {
        const { buffer, bytesRead } = await file.read(Buffer.alloc(64 * 1024), 0, 64 * 1024, 0)
        if (SECRET_TEXT.test(buffer.toString('latin1', 0, bytesRead))) secret.push(path)
      } finally {
        await file.close()
      }
    }
  }
  return { secret, large }
}

/** Commits exactly these files as they are on the disk. Gives null if the person decides against it. */
export async function commitGit(
  root: string, message: string, paths: string[], confirm: (risks: { secret: string[]; large: string[] }) => Promise<boolean>
): Promise<GitState | null> {
  const text = message.trim()
  if (!text) throw new Error('Write a message that says what you changed.')
  if (text.length > 20_000 || text.includes('\0')) throw new Error('That message is too long.')
  const status = await readStatus(root)
  if (!status) throw new Error('This folder doesn\'t use Git yet.')
  if (!status.branch) throw new Error('No branch is checked out. Switch to one in the Terminal first.')
  if (status.entries.some((entry) => entry.change === 'conflict') || await isMerging(root)) throw new Error('A merge isn\'t finished. Finish it in the Terminal first.')
  const wanted = new Set(paths)
  const entries = status.entries.filter((entry) => wanted.has(entry.path))
  if (!wanted.size) throw new Error('Choose the files to commit.')
  if (entries.length !== wanted.size) throw new Error('The files have changed since. Check the list and try again.')
  const risks = await findRisks(status.top, entries)
  if ((risks.secret.length || risks.large.length) && !(await confirm(risks))) return null

  // Names go in as data, so one that looks like an option or a pattern stays a name.
  const fromInput = ['--pathspec-from-file=-', '--pathspec-file-nul']
  const list = (names: string[]): string => names.map((name) => `${name}\0`).join('')
  const added = entries.filter((entry) => !entry.tracked).map((entry) => entry.full)
  if (added.length) await must(status.top, ['--literal-pathspecs', 'add', ...fromInput], list(added))
  try {
    // With --only, files that were staged elsewhere stay out of this commit.
    await must(status.top, ['--literal-pathspecs', '-c', 'user.useConfigOnly=true', 'commit', '--quiet', '--only', '-m', text, ...fromInput],
      list(entries.flatMap((entry) => (entry.from ? [entry.full, entry.from] : [entry.full]))))
  } catch (error) {
    // Makes new files new again. The files themselves aren't touched.
    if (added.length) await git(status.top, ['--literal-pathspecs', 'rm', '--cached', '--force', '--quiet', '--ignore-unmatch', ...fromInput], list(added)).catch(() => {})
    throw error
  }
  return gitState(root)
}

async function connected(root: string, pulling = false): Promise<Remote & { branch: string }> {
  const status = await readStatus(root)
  if (!status) throw new Error('This folder doesn\'t use Git yet.')
  if (!status.branch) throw new Error('No branch is checked out. Switch to one in the Terminal first.')
  const remote = await findRemote(root, status.branch, pulling)
  if (!remote) throw new Error('Add the GitHub address first.')
  return { branch: status.branch, ...remote }
}

const fetchFrom = (root: string, { name, url }: { name: string; url: string }): Promise<string> =>
  must(root, ['fetch', '--quiet', '--no-recurse-submodules', name], undefined, url)

/** Asks the remote for new commits, without changing any files. */
export async function fetchGit(root: string): Promise<GitState> {
  await fetchFrom(root, await connected(root, true))
  return gitState(root)
}

export async function pushGit(root: string): Promise<GitState> {
  const { branch, name, url, follows, linked } = await connected(root)
  if (follows && follows !== branch) throw new Error(`This branch follows "${follows}". Push it in the Terminal, so it goes where you mean.`)
  // Named in full, so no setting can push other branches or force anything.
  const { code, err } = await git(root, ['push', '--quiet', '--porcelain', ...(linked ? [] : ['--set-upstream']), name, `refs/heads/${branch}:refs/heads/${branch}`])
    .then((result) => ({ ...result, err: `${result.err}\n${result.out}` }))
  if (code === 0) return gitState(root)
  const reason = explain(err, url)
  if (reason.includes('Pull them first')) {
    // Learn about the newer commits, so that they can be pulled.
    await fetchFrom(root, { name, url }).catch(() => {})
    if ((await git(root, ['merge-base', 'HEAD', `refs/remotes/${name}/${branch}`])).code !== 0) {
      throw new Error(`The repository on ${serviceName(url)} already has other files. Use the address of an empty one.`)
    }
    const { ahead, behind } = await gitState(root)
    if (ahead && behind) throw new Error(`${serviceName(url)} has newer commits. Run "git pull --no-rebase" in the Terminal to join them with yours, then push again.`)
  }
  throw new Error(reason)
}

/** Brings in new commits, but only when nothing has to be merged. */
export async function pullGit(root: string): Promise<GitState> {
  const { branch, name, url, follows } = await connected(root, true)
  await fetchFrom(root, { name, url })
  await must(root, ['merge', '--ff-only', '--no-autostash', '--quiet', `refs/remotes/${name}/${follows ?? branch}`], undefined, url)
  return gitState(root)
}
