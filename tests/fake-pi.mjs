import { spawn } from 'node:child_process'
import { timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import ssh2 from 'ssh2'

const { Server, utils } = ssh2
const SFTP = ['/usr/libexec/sftp-server', '/usr/lib/openssh/sftp-server'].find((path) => existsSync(path))
const same = (a, b) => a.length === b.length && timingSafeEqual(a, b)

/** Stands in for a Raspberry Pi: a real SSH server on this computer, with a home folder of its own. */
export async function fakePi(home, { user = 'pi', password = 'berry', port = 0, hostKey = utils.generateKeyPairSync('ed25519').private } = {}) {
  await mkdir(home, { recursive: true })
  const model = join(home, 'model')
  await writeFile(model, 'Raspberry Pi Zero W Rev 1.1\0')
  const clients = new Set()
  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    clients.add(client)
    const programs = new Set()
    client.on('error', () => {})
    client.on('close', () => {
      clients.delete(client)
      // As a real server does when the connection is gone.
      for (const program of programs) program.stdin.end()
    })
    client.on('authentication', async (context) => {
      if (context.username !== user) return context.reject()
      if (context.method === 'password') return context.password === password ? context.accept() : context.reject()
      if (context.method !== 'publickey') return context.reject(['password', 'publickey'])
      const lines = (await readFile(join(home, '.ssh', 'authorized_keys'), 'utf8').catch(() => '')).split('\n').filter(Boolean)
      const key = lines.map((line) => utils.parseKey(line)).find((item) => same(item.getPublicSSH(), context.key.data))
      if (key && (!context.signature || key.verify(context.blob, context.signature, context.hashAlgo) === true)) context.accept()
      else context.reject()
    })
    client.on('session', (accept) => accept().on('subsystem', (acceptIt, reject, { name }) => {
      if (name !== 'sftp') return reject()
      // The same program that a real Pi uses. It starts in the home folder.
      const channel = acceptIt()
      const program = spawn(SFTP, [], { cwd: home, env: { HOME: home } })
      programs.add(program)
      program.stdin.on('error', () => {})
      channel.pipe(program.stdin)
      program.stdout.on('data', (data) => channel.writable && channel.write(data))
      program.on('close', () => { programs.delete(program); if (channel.writable) channel.end() })
    }).on('exec', (acceptExec, _reject, { command }) => {
      const channel = acceptExec()
      const program = spawn('/bin/sh', ['-c', command.replace('/proc/device-tree/model', model)], { env: { HOME: home, PATH: process.env.PATH } })
      programs.add(program)
      program.stdin.on('error', () => {})
      channel.pipe(program.stdin)
      program.stdout.on('data', (data) => channel.writable && channel.write(data))
      program.stderr.on('data', (data) => channel.writable && channel.stderr.write(data))
      program.on('close', (code) => {
        programs.delete(program)
        if (!channel.writable) return
        channel.exit(code ?? 1)
        channel.end()
      })
    }))
  })
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  const drop = () => { for (const client of clients) client.end() }
  return {
    port: server.address().port,
    hostKey,
    /** Ends every connection, as when Wi-Fi goes away. */
    drop,
    close: () => { drop(); return new Promise((resolve) => server.close(resolve)) }
  }
}
