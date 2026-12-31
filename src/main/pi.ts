import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { app } from 'electron'
import { Client, utils, type AnyAuthMethod, type ClientChannel, type ConnectConfig } from 'ssh2'
import type { BuildResult, Problem } from '../shared/api'
import type { Pi, PisState } from '../shared/pi'
import { FORGET, RUN, SETUP } from './piPrograms'
import { checkPython } from './python'
import { oneAtATime, onStop, wasStopped } from './runner'
import { saveSettings, settings, type SavedPi } from './settings'
import { loadSketch } from './sketch'

// Runs Python projects on a Raspberry Pi over SSH.
// The password, or the person's own SSH key, is used once, to let this app's own key sign in. It is never saved.

const CONNECT_LIMIT = 20_000
const MAX_PROJECT_BYTES = 20 * 1024 * 1024
const MAX_OUTPUT = 200_000

const saved = (): SavedPi[] => settings().pis ?? []
const chosen = (): SavedPi | undefined => saved().find((pi) => pi.id === settings().pi)

export const pisState = (): PisState => ({
  pis: saved().map(({ id, host, user, name }): Pi => ({ id, host, user, name })),
  chosen: chosen()?.id ?? null,
  online
})

let online: string | null = null
let onChange = (): void => {}
export const onPiState = (listener: () => void): void => { onChange = listener }
/** Set by the connection in piFiles.ts. */
export function setOnline(id: string | null): void {
  if (online === id) return
  online = id
  onChange()
}

/** This app's key pair, made the first time it is needed. */
function keys(): { private: string; public: string } {
  const file = join(app.getPath('userData'), 'pi-key')
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as { private: string; public: string }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error("The app's key for your Raspberry Pi can't be read.")
    const made = utils.generateKeyPairSync('ed25519', { comment: 'embed-code-editor' })
    writeFileSync(file, JSON.stringify(made), { mode: 0o600 })
    return made
  }
}

/** "raspberrypi.local", or with a port as in "192.168.1.20:2222". */
function addressOf(host: string): { host: string; port: number } {
  const [, name, port] = /^([A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?)(?::(\d{1,5}))?$/.exec(host) ?? []
  if (!name || (port && (Number(port) < 1 || Number(port) > 65535))) {
    throw new Error('Use an address like raspberrypi.local or 192.168.1.20.')
  }
  return { host: name, port: port ? Number(port) : 22 }
}

const OTHER_PI = 'This is not the same Raspberry Pi as before, so nothing was sent. If you set yours up again, remove it from the list and add it again.'

const REFUSED = 'The Raspberry Pi did not accept the user name or password.'

/** True when trying again by itself can't help. Repeated refusals can also make a Pi block this computer. */
export const isFinal = (error: Error): boolean => error.message === REFUSED || error.message === OTHER_PI

/** What to do about a failed connection, in plain words. */
function explain(error: Error & { level?: string; code?: string }, host: string): Error {
  if (error.level === 'client-authentication') return new Error(REFUSED)
  if (error.code === 'ENOTFOUND' || error.code === 'EAI_AGAIN') return new Error(`Nothing called ${host} was found. Check that the Pi is on and on the same network, or use its IP address.`)
  if (error.code === 'ECONNREFUSED') return new Error('The Raspberry Pi refused the connection. Turn on SSH on it: open raspi-config, then Interface Options.')
  if (error.code === 'EHOSTUNREACH' || error.code === 'ENETUNREACH') {
    return new Error(`${host} can't be reached. Check that both are on the same network.${process.platform === 'darwin' ? ' On a Mac, also check System Settings, Privacy & Security, Local Network.' : ''}`)
  }
  if (error.level === 'client-timeout' || error.code === 'ETIMEDOUT') return new Error('The Raspberry Pi did not answer. Check that it is on and on the same network.')
  return new Error(`Could not connect to the Raspberry Pi: ${error.message}`)
}

/** Connects, and makes sure it is the Pi that was added. Gives the Pi's own fingerprint for a new one. */
function connect(pi: { host: string; user: string; fingerprint?: string }, signIn: ConnectConfig): Promise<{ client: Client; fingerprint: string }> {
  const address = addressOf(pi.host)
  const client = new Client()
  let fingerprint = ''
  let other = false
  return new Promise((resolve, reject) => {
    // Pressing Stop while connecting.
    const cancel = onStop(() => {
      client.destroy()
      reject(new Error('Stopped.'))
    })
    client
      .on('ready', () => {
        cancel()
        resolve({ client, fingerprint })
      })
      // Also catches errors after connecting, which would end the app without a listener.
      .on('error', (error) => {
        cancel()
        client.destroy()
        reject(other ? new Error(OTHER_PI) : explain(error, address.host))
      })
      .on('close', () => {
        cancel()
        reject(new Error('The Raspberry Pi closed the connection.'))
      })
      .connect({
        ...address,
        username: pi.user,
        readyTimeout: CONNECT_LIMIT,
        keepaliveInterval: 10_000,
        keepaliveCountMax: 3,
        hostVerifier: (key: Buffer) => {
          fingerprint = createHash('sha256').update(key).digest('base64')
          other = pi.fingerprint !== undefined && pi.fingerprint !== fingerprint
          return !other
        },
        ...signIn
      })
  })
}

/** The keys that ssh in a terminal would use for this address, from the person's own SSH settings. */
async function ownKeys({ host, user }: { host: string; user: string }): Promise<AnyAuthMethod[]> {
  const { host: name, port } = addressOf(host)
  // "-G" only prints the settings. It doesn't connect.
  const text = await new Promise<string>((resolve) => {
    execFile('ssh', ['-G', '-l', user, '-p', String(port), '--', name], { timeout: 5000, windowsHide: true }, (_error, out) => resolve(out ?? ''))
  })
  const settingsOf = (option: string): string[] => [...text.matchAll(new RegExp(`^${option} (.+)$`, 'gm'))]
    .map(([, value]) => value!.trim().replace(/^~(?=[\\/])/, homedir()))
  const usual = ['id_ed25519', 'id_ecdsa', 'id_rsa'].map((file) => join(homedir(), '.ssh', file))
  const named = settingsOf('identityfile')
  let locked = false
  const methods: AnyAuthMethod[] = []
  for (const file of named.length ? named : usual) {
    const key = await readFile(file).catch(() => null)
    if (!key) continue
    const parsed = utils.parseKey(key)
    if (!(parsed instanceof Error)) methods.push({ type: 'publickey', username: user, key })
    else if (/encrypted/i.test(parsed.message)) locked = true
  }
  // Holds keys that are unlocked already, or kept by an app such as 1Password.
  const [chosenAgent] = settingsOf('identityagent').filter((value) => value !== 'SSH_AUTH_SOCK')
  const agent = chosenAgent === 'none' ? undefined : (chosenAgent ?? process.env.SSH_AUTH_SOCK)
  if (agent) methods.push({ type: 'agent', username: user, agent })
  if (!methods.length) {
    throw new Error(locked ? "Your SSH key is locked with a passphrase. Run ssh-add in the Terminal first, or enter the Pi's password." : "No SSH key was found on this computer. Enter the Pi's password.")
  }
  return methods
}

const start = (client: Client, command: string): Promise<ClientChannel> =>
  new Promise((resolve, reject) => client.exec(command, (error, channel) => (error ? reject(error) : resolve(channel))))

/** Runs a short program on the Pi with one line of input, and gives what it printed. */
async function ask(client: Client, command: string, input: object): Promise<string> {
  const channel = await start(client, command)
  let out = ''
  let err = ''
  channel.setEncoding('utf8').on('data', (text: string) => (out += text))
  channel.stderr.setEncoding('utf8').on('data', (text: string) => (err += text))
  channel.end(`${JSON.stringify(input)}\n`)
  const code = await new Promise<number | null>((resolve) => channel.on('close', (exit: number | null) => resolve(exit ?? null)))
  if (code === 127) throw new Error('This computer has no Python 3. Set up the Pi with Raspberry Pi OS.')
  if (code !== 0) throw new Error(`The Raspberry Pi could not be set up. ${err.trim().split('\n').pop() ?? ''}`.trim())
  return out
}

export async function addPi(host: string, user: string, password: string): Promise<PisState> {
  const address = host.trim()
  const name = user.trim()
  addressOf(address)
  if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/.test(name)) throw new Error('Enter the user name you chose when you set up the Pi.')
  const key = keys()
  const target = { host: address, user: name }
  const { client, fingerprint } = await connect(target, password ? { password } : { authHandler: await ownKeys(target) }).catch((error: Error) => {
    throw !password && error.message === REFUSED ? new Error("The Raspberry Pi did not accept this computer's SSH key. Check the user name, or enter the password.") : error
  })
  let model: string
  try {
    model = String((JSON.parse(await ask(client, SETUP, { key: key.public })) as { model: unknown }).model)
  } finally {
    client.end()
  }
  // Checks that the key works, so a problem shows now and not at the first Run.
  const again = await connect({ ...target, fingerprint }, { privateKey: key.private })
  again.client.end()
  const pi: SavedPi = { ...target, id: randomUUID(), name: model.slice(0, 80) || 'Raspberry Pi', fingerprint }
  saveSettings({ pis: [...saved().filter((item) => item.host !== address || item.user !== name), pi], pi: pi.id })
  return pisState()
}

/** Connects to a Pi from the list with this app's key. */
export async function connectSaved(id: string): Promise<{ client: Client }> {
  const pi = saved().find((item) => item.id === id)
  if (!pi) throw new Error('That Raspberry Pi is no longer in the list.')
  // Notices within about 20 seconds that the Pi is gone.
  return connect(pi, { privateKey: keys().private, keepaliveInterval: 5000 })
}

export function choosePi(id: string): PisState {
  if (!saved().some((pi) => pi.id === id)) throw new Error('That Raspberry Pi is no longer in the list.')
  saveSettings({ pi: id })
  return pisState()
}

/** Forgets a Pi. Also takes this app's key off it, if it can be reached. */
export async function removePi(id: string): Promise<PisState> {
  const pi = saved().find((item) => item.id === id)
  if (!pi) return pisState()
  const left = saved().filter((item) => item !== pi)
  saveSettings({ pis: left, pi: settings().pi === id ? left[0]?.id : settings().pi })
  try {
    const { client } = await connect(pi, { privateKey: keys().private, readyTimeout: 5000 })
    await ask(client, FORGET, { key: keys().public }).finally(() => client.end())
  } catch {
    // It may be off for good. It is out of the list either way.
  }
  return pisState()
}

/** The project's files for the Pi, by path. */
async function pack(root: string, files: string[]): Promise<Record<string, string>> {
  const packed: Record<string, string> = {}
  let size = 0
  for (const path of files) {
    const file = join(root, path)
    size += (await stat(file)).size
    if (size > MAX_PROJECT_BYTES) throw new Error('This project is larger than 20 MB. Move large files out of its folder.')
    packed[path] = (await readFile(file)).toString('base64')
  }
  return packed
}

/** The place in the project where a Python program failed, from its last error message. */
export function problemsIn(output: string, name: string, files: string[]): Problem[] {
  const last = Math.max(output.lastIndexOf('Traceback (most recent call last)'), 0)
  const text = output.slice(last)
  const places = [...text.matchAll(/^\s*File "([^"]+)", line (\d+)/gm)]
    .map((found) => ({ path: found[1]!.split(`/embed/${name}/`).pop()!, line: Number(found[2]), end: found.index }))
    .filter(({ path }) => files.includes(path))
  const place = places.at(-1)
  if (!place) return []
  const message = text.slice(place.end).split('\n').filter((line) => /^\w[\w.]*(:|$)/.test(line)).at(-1) ?? 'The program stopped here.'
  const missing = /No module named '([^'.]+)/.exec(message)?.[1]
  return [{
    path: place.path, file: place.path, line: place.line, column: 1, severity: 'error', message, missingHeader: null,
    hint: missing ? `Install ${missing} on the Raspberry Pi first.`
      : message.startsWith('EOFError') ? "Programs can't ask for typed text here yet."
      : null
  }]
}

/** Sends the project to the chosen Pi and runs it until it ends or is stopped. */
export const runOnPi = (root: string, onStarted: () => void, onText: (text: string) => void): Promise<BuildResult> =>
  oneAtATime(async () => {
    const pi = chosen()
    if (!pi) throw new Error('Add your Raspberry Pi first.')
    const { files, kind } = await loadSketch(root)
    if (kind !== 'python') throw new Error('Only Python projects run on a Raspberry Pi.')
    const job = { name: basename(root), main: files[0]!, files: await pack(root, files) }
    // Mistakes that keep the code from starting are quicker to find here. A check that can't run must not stop the program.
    const check = await checkPython(root, files).catch(() => null)
    if (check && check.status !== 'ok') return check
    let output = ''
    const result = (status: BuildResult['status'], problems: Problem[] = []): BuildResult =>
      ({ status, output, problems, flash: null, ram: null, upload: null, program: true })
    let client: Client
    try {
      ({ client } = await connect(pi, { privateKey: keys().private }))
    } catch (error) {
      if (wasStopped()) return result('stopped')
      throw error
    }

    // A program can print faster than the window can show, so text is sent on in batches.
    let waiting = ''
    const flush = (): void => {
      if (waiting) onText(waiting)
      waiting = ''
    }
    const timer = setInterval(flush, 100)
    let timeLimit: NodeJS.Timeout | undefined
    let stopWatching = (): void => {}
    try {
      const lost = new Promise<never>((_, reject) => client.once('close', () => reject(new Error('The connection to the Raspberry Pi was lost.'))))
      lost.catch(() => {})
      const channel = await Promise.race([start(client, RUN), lost])
      let setupText = ''
      let started = false
      channel.stderr.setEncoding('utf8').on('data', (text: string) => {
        setupText += text
        if (started || !setupText.includes('started\n')) return
        started = true
        onStarted()
      })
      channel.setEncoding('utf8').on('data', (text: string) => {
        // What a program prints while it is being interrupted is about the interruption.
        if (wasStopped()) return
        output = (output + text).slice(-MAX_OUTPUT)
        waiting = (waiting + text).slice(-MAX_OUTPUT)
      })
      const ended = new Promise<number | null>((resolve) => channel.on('close', (code: number | null) => resolve(code ?? null)))
      stopWatching = onStop(() => {
        channel.end()
        timeLimit = setTimeout(() => client.destroy(), 8000)
      })
      channel.write(`${JSON.stringify(job)}\n`)
      const code = await Promise.race([ended, lost]).catch((error: unknown) => {
        if (wasStopped()) return null
        throw error
      })
      if (wasStopped()) return result('stopped')
      if (!started) throw new Error(`The program could not be started. ${setupText.trim().split('\n').pop() ?? ''}`.trim())
      return code === 0 ? result('ok') : result('failed', problemsIn(output, job.name, files))
    } finally {
      stopWatching()
      clearTimeout(timeLimit)
      clearInterval(timer)
      flush()
      client.end()
    }
  })
