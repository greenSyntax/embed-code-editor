// Downloads the pinned arduino-cli into vendor/ and checks it against Arduino's published checksum.
// Then installs the Arduino Uno package into .arduino/. Nothing is written outside this project.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const VERSION = '1.6.1'
const BUILDS = {
  'darwin-arm64': ['macOS_ARM64.tar.gz', 'cd697d98d9ae4453e20d3858cb10526180a6cf1d56bf410894ffaee74a8e1c72'],
  'darwin-x64': ['macOS_64bit.tar.gz', 'b8573ef13a7bac853028d70dcb286df98ca925f5f747c03f3f3adebf012c8271'],
  'win32-x64': ['Windows_64bit.zip', 'af2575009a30a0e7963985322857c8ec2439f8ed026c06f293219ee314f99d87'],
  'win32-arm64': ['Windows_ARM64.zip', 'f2d8984f87bc29b19fd6d0db12d43ddc67babb644a2571024a8a9c8adb894034'],
  'linux-x64': ['Linux_64bit.tar.gz', 'dfc19ec8da960ac5ab8b527a8964ce1ba9252b29bf025971c496efc3294f24c4'],
  'linux-arm64': ['Linux_ARM64.tar.gz', '99d1399218d0ff6979356c922a90758829537ca69835dc0cd85244cf6bb985c6']
}

const project = resolve(import.meta.dirname, '..')
const target = `${process.platform}-${process.arch}`
const build = BUILDS[target]
if (!build) throw new Error(`No arduino-cli build is listed for ${target}.`)

const folder = join(project, 'vendor', 'arduino-cli', target)
const cli = join(folder, process.platform === 'win32' ? 'arduino-cli.exe' : 'arduino-cli')

if (!existsSync(cli) || !execFileSync(cli, ['version'], { encoding: 'utf8' }).includes(VERSION)) {
  const [suffix, expected] = build
  const name = `arduino-cli_${VERSION}_${suffix}`
  console.log(`Downloading ${name}`)
  const response = await fetch(`https://github.com/arduino/arduino-cli/releases/download/v${VERSION}/${name}`)
  if (!response.ok) throw new Error(`Download failed: ${response.status}`)
  const data = Buffer.from(await response.arrayBuffer())
  const actual = createHash('sha256').update(data).digest('hex')
  if (actual !== expected) throw new Error(`Checksum mismatch for ${name}: ${actual}`)
  console.log('Checksum matches')
  mkdirSync(folder, { recursive: true })
  const archive = join(folder, name)
  writeFileSync(archive, data)
  execFileSync('tar', ['-xf', archive, '-C', folder])
  rmSync(archive)
}
console.log(execFileSync(cli, ['version'], { encoding: 'utf8' }).trim())

const data = join(project, '.arduino')
const env = {
  ...process.env,
  ARDUINO_DIRECTORIES_DATA: join(data, 'data'),
  ARDUINO_DIRECTORIES_DOWNLOADS: join(data, 'downloads'),
  ARDUINO_DIRECTORIES_USER: join(data, 'user'),
  ARDUINO_UPDATER_ENABLE_NOTIFICATION: 'false'
}
for (const args of [['core', 'update-index'], ['core', 'install', 'arduino:avr']]) {
  const { status } = spawnSync(cli, args, { env, stdio: 'inherit' })
  if (status !== 0) process.exit(status ?? 1)
}
