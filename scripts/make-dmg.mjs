// Makes dist/Embed-Code-Editor-<version>-universal.dmg, which runs on Apple silicon and Intel Macs.
// It is signed with the Developer ID certificate in the keychain. Apple also checks it if there is a
// notarytool profile. See "Make the Mac installer" in the README.
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync } from 'node:fs'
import { join, resolve } from 'node:path'

const PROFILE = 'embed-code-editor'
const project = resolve(import.meta.dirname, '..')
const run = (program, args, env = process.env) => execFileSync(program, args, { cwd: project, env, stdio: 'inherit' })

run(process.execPath, ['scripts/setup-tools.mjs', '--universal'])
// node-pty's package loses the permission to run its helper.
for (const arch of ['arm64', 'x64']) chmodSync(join(project, 'node_modules', 'node-pty', 'prebuilds', `darwin-${arch}`, 'spawn-helper'), 0o755)

const notarize = spawnSync('xcrun', ['notarytool', 'history', '--keychain-profile', PROFILE]).status === 0
if (!notarize) console.log('\nApple will not check this one, so other Macs will refuse to open it at first. The README explains how to set that up.\n')
run(join(project, 'node_modules', '.bin', 'electron-builder'), ['--mac', '--universal', '--publish', 'never'], {
  ...process.env, EMBED_HOST_ARCH: process.arch, ...(notarize && { APPLE_KEYCHAIN_PROFILE: PROFILE })
})
