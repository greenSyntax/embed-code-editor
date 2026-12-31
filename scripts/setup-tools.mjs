// Downloads the pinned build and code suggestion tools into vendor/ and checks their published checksums.
// Then installs the Arduino Uno package into .arduino/. Nothing is written outside this project.
// With --universal, makes tools that run on both kinds of Mac instead, for the installer.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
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

// Reads sketches for code suggestions. It needs clangd, which does the C++ analysis.
const SERVER_VERSION = '0.7.7'
const SERVER_BUILDS = {
  'darwin-arm64': ['macOS_ARM64.tar.gz', '77f3a9fa71bd4c61dd293c6b623cebfaf424f6b794ede1a7b042e9b42a76e4c5'],
  'darwin-x64': ['macOS_64bit.tar.gz', 'c86b838efe247d45d32f585696af9aa114d5527a2cfc52cdcac1845343bc4a3b'],
  'win32-x64': ['Windows_64bit.zip', '1b034b53b13df7e5126eccfae9b6bbfa2b99d72ebdd888812713db8347eebfea'],
  'linux-x64': ['Linux_64bit.tar.gz', 'a9586965f951ffe8d2c366fb0206a1fa672bec5f3b38f2a3883fcf3abada6a2e']
}
const CLANGD_VERSION = '23.1.0'
const CLANGD_MAC = ['mac', '1082e6638223b785ca2daf0939f13afcd0bb95c84ee9a4bbaff4745365159253']
const CLANGD_BUILDS = {
  'darwin-arm64': CLANGD_MAC,
  'darwin-x64': CLANGD_MAC,
  'win32-x64': ['windows', '23412a240756a162e7b98a282f36aa2a23a88db5ce16a0cbc4fef7253768c810'],
  'linux-x64': ['linux', 'e53b1a96196095faedb7642cf64964f7fb9ad4a0c1f00dd2c172a3d9dcbafdfd']
}

const project = resolve(import.meta.dirname, '..')
const target = `${process.platform}-${process.arch}`
const exe = process.platform === 'win32' ? '.exe' : ''
const build = BUILDS[target]
if (!build) throw new Error(`No arduino-cli build is listed for ${target}.`)

/** Downloads an archive, checks it, and unpacks it into vendor/<tool>/<target>. */
async function download(tool, url, expected, into = target) {
  const name = url.split('/').pop()
  console.log(`Downloading ${name}`)
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Download failed: ${response.status}`)
  const data = Buffer.from(await response.arrayBuffer())
  const actual = createHash('sha256').update(data).digest('hex')
  if (actual !== expected) throw new Error(`Checksum mismatch for ${name}: ${actual}`)
  console.log('Checksum matches')
  const folder = join(project, 'vendor', tool, into)
  mkdirSync(folder, { recursive: true })
  const archive = join(folder, name)
  writeFileSync(archive, data)
  // tar can't open ZIP files on Linux.
  if (process.platform === 'linux' && name.endsWith('.zip')) execFileSync('unzip', ['-qo', archive, '-d', folder])
  else execFileSync('tar', ['-xf', archive, '-C', folder])
  rmSync(archive)
}

/** Runs a tool to see whether the pinned version is already there. */
const isReady = (file, args, version) =>
  existsSync(file) && execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).includes(version)

const cli = join(project, 'vendor', 'arduino-cli', target, `arduino-cli${exe}`)
if (!isReady(cli, ['version'], VERSION)) {
  await download(
    'arduino-cli',
    `https://github.com/arduino/arduino-cli/releases/download/v${VERSION}/arduino-cli_${VERSION}_${build[0]}`,
    build[1]
  )
}
console.log(execFileSync(cli, ['version'], { encoding: 'utf8' }).trim())

const server = SERVER_BUILDS[target]
const analyzer = CLANGD_BUILDS[target]
if (server && analyzer) {
  const releases = 'https://github.com/arduino/arduino-language-server/releases/download'
  const marker = join(project, 'vendor', 'arduino-language-server', target, `version-${SERVER_VERSION}`)
  if (!existsSync(marker)) {
    await download(
      'arduino-language-server',
      `${releases}/${SERVER_VERSION}/arduino-language-server_${SERVER_VERSION}_${server[0]}`,
      server[1]
    )
    writeFileSync(marker, '')
  }
  const clangd = join(project, 'vendor', 'clangd', target, `clangd_${CLANGD_VERSION}`, 'bin', `clangd${exe}`)
  if (!isReady(clangd, ['--version'], CLANGD_VERSION)) {
    await download(
      'clangd',
      `https://github.com/clangd/clangd/releases/download/${CLANGD_VERSION}/clangd-${analyzer[0]}-${CLANGD_VERSION}.zip`,
      analyzer[1]
    )
  }
  console.log(`Arduino Language Server ${SERVER_VERSION}, clangd ${CLANGD_VERSION}`)
} else {
  console.log(`Code suggestions aren't available for ${target}.`)
}

if (process.argv.includes('--universal')) {
  if (process.platform !== 'darwin') throw new Error('Mac installers can only be made on a Mac.')
  const other = process.arch === 'arm64' ? 'darwin-x64' : 'darwin-arm64'
  for (const [tool, version, url, [file, checksum]] of [
    ['arduino-cli', VERSION, `https://github.com/arduino/arduino-cli/releases/download/v${VERSION}/arduino-cli_${VERSION}_`, BUILDS[other]],
    ['arduino-language-server', SERVER_VERSION, `https://github.com/arduino/arduino-language-server/releases/download/${SERVER_VERSION}/arduino-language-server_${SERVER_VERSION}_`, SERVER_BUILDS[other]]
  ]) {
    const folder = join(project, 'vendor', tool, 'darwin-universal')
    const marker = join(folder, `version-${version}`)
    if (existsSync(marker)) continue
    await download(tool, url + file, checksum, other)
    rmSync(folder, { recursive: true, force: true })
    cpSync(join(project, 'vendor', tool, target), folder, { recursive: true })
    execFileSync('lipo', ['-create', ...[target, other].map((name) => join(project, 'vendor', tool, name, tool)), '-output', join(folder, tool)])
    writeFileSync(marker, '')
  }
  console.log('Tools for both kinds of Mac are ready')
  process.exit()
}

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
