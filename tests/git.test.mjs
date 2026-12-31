import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch } from './launch.mjs'

// A folder on this computer stands in for GitHub, and Git's own settings are kept apart from the person's.
let temp, root, hub, other, env, app, page

const git = (folder, ...args) => execFileSync('git', args, { cwd: folder, env, encoding: 'utf8', stdio: 'pipe' }).trim()
const panel = () => page.getByRole('region', { name: 'Git', exact: true })
const row = (path) => panel().locator('li', { has: page.getByRole('checkbox', { name: `Commit ${path}`, exact: true }) })
const box = (path) => page.getByRole('checkbox', { name: `Commit ${path}`, exact: true })
const button = (name) => panel().getByRole('button', { name, exact: true })
/** Waits for a message and closes it, so that it can't be taken for the next one. */
const toast = async (text) => {
  const found = page.locator('.toast', { hasText: text })
  await found.first().getByRole('button', { name: 'Dismiss' }).click()
  await found.waitFor({ state: 'detached' })
}
const refresh = () => button('Refresh').click()
const message = (text) => page.getByLabel('Commit message').fill(text)
/** Answers the app's question about risky files, and remembers what it asked. */
const answer = (response) => app.evaluate(({ dialog }, choice) => {
  globalThis.asked = []
  dialog.showMessageBox = async (_, options) => { globalThis.asked.push(options); return { response: choice } }
}, response)
const asked = () => app.evaluate(() => globalThis.asked)

before(async () => {
  temp = await realpath(await mkdtemp(join(tmpdir(), 'embed-git-')))
  root = join(temp, 'Blink')
  hub = join(temp, 'hub', 'blink.git')
  other = join(temp, 'other')
  const settings = join(temp, 'gitconfig')
  env = { ...process.env, GIT_CONFIG_GLOBAL: settings, GIT_CONFIG_NOSYSTEM: '1' }
  for (const name of ['GIT_DIR', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL']) delete env[name]
  await mkdir(join(root, 'src'), { recursive: true })
  await mkdir(hub, { recursive: true })
  await writeFile(settings, `[url "file://${join(temp, 'hub')}/"]\n\tinsteadOf = https://github.com/you/\n`)
  await writeFile(join(root, 'Blink.ino'), 'void setup() {}\nvoid loop() {}\n')
  await writeFile(join(root, 'motor.h'), '#pragma once\n')
  await writeFile(join(root, 'src', '-x [1].h'), 'int odd;\n')
  git(hub, 'init', '--quiet', '--bare', '--initial-branch=main')
  ;({ app, page } = await launch(temp, root, env))
  await page.getByRole('button', { name: 'Git', exact: true }).click()
})

after(async () => {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {})
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const shot = async (name) => {
  const folder = process.env.SCREENSHOT_GIT
  if (!folder) return
  for (const theme of ['light', 'dark']) {
    await app.evaluate(({ nativeTheme }, value) => { nativeTheme.themeSource = value }, theme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(folder, `${name}-${theme}.png`) })
  }
}

test('sets up Git and refuses an address with a password', async () => {
  await panel().getByText("This folder doesn't use Git yet", { exact: false }).waitFor()
  await panel().getByText(root, { exact: true }).waitFor()
  await shot('none')
  const address = page.getByLabel('GitHub address')
  for (const [text, reason] of [
    ['https://me:token@github.com/you/blink.git', 'Leave the user name and password out'],
    ['--upload-pack=touch', 'Use an address like'], ['ext::sh -c id', 'Use an address like'], ['/etc', 'Use an address like']
  ]) {
    await address.fill(text)
    await button('Set up Git').click()
    await toast(reason)
  }
  assert.ok(!existsSync(join(root, '.git')))
  await address.fill('https://github.com/you/blink.git')
  await button('Set up Git').click()
  await toast('Git is ready')
  assert.equal(git(root, 'symbolic-ref', 'HEAD'), 'refs/heads/main')
  assert.match(await readFile(join(root, '.gitignore'), 'utf8'), /^build\/$/m)
  await panel().getByText('github.com/you/blink', { exact: true }).waitFor()
  // The bottom bar shows the branch without leaving the window.
  await page.locator('.status-bar .branch', { hasText: 'main' }).waitFor()
})

test('asks for a name and email before the first commit', async () => {
  await page.getByLabel('Your name').fill('Test Person')
  await page.getByLabel('Your email').fill('nobody')
  await button('Save').click()
  await toast('Type an email address')
  await page.getByLabel('Your email').fill('test@example.com')
  await button('Save').click()
  await page.getByLabel('Commit message').waitFor()
  assert.equal(git(root, 'config', '--global', 'user.email'), 'test@example.com')
})

test('commits every file the first time and pushes', async () => {
  // Nothing is in Git yet, so all files start chosen.
  for (const path of ['Blink.ino', 'motor.h', '.gitignore', 'src/-x [1].h']) assert.ok(await box(path).isChecked(), path)
  assert.ok(await button('Commit').isDisabled())
  await message('First version\n\n# keeps this line')
  await button('Commit and Push').click()
  await toast('Pushed to GitHub')
  await panel().getByText('No changes to commit.').waitFor()
  assert.equal(git(hub, 'log', '-1', '--format=%an %s', 'main'), 'Test Person First version')
  assert.match(git(hub, 'log', '-1', '--format=%b', 'main'), /# keeps this line/)
  assert.equal(git(hub, 'ls-tree', '-r', '--name-only', 'main').split('\n').length, 4)
  assert.equal(git(root, 'rev-parse', '--abbrev-ref', 'main@{upstream}'), 'origin/main')
})

test('lists tracked and untracked files apart, and commits only the chosen ones', async () => {
  await writeFile(join(root, 'Blink.ino'), 'void setup() {}\nvoid loop() { delay(1); }\n')
  await writeFile(join(root, 'new.h'), 'int added;\n')
  await writeFile(join(root, 'staged.h'), 'int staged;\n')
  await unlink(join(root, 'motor.h'))
  git(root, 'add', 'staged.h')
  await refresh()
  const changes = page.getByRole('region', { name: 'Changes', exact: true })
  const untracked = page.getByRole('region', { name: 'Untracked' })
  await untracked.getByText('new.h').waitFor()
  assert.equal(await changes.locator('li').count(), 3)
  assert.equal(await row('motor.h').getAttribute('data-change'), 'deleted')
  assert.ok(await box('Blink.ino').isChecked())
  assert.ok(!(await box('new.h').isChecked()))
  await shot('changes')
  await box('staged.h').uncheck()
  await box('motor.h').uncheck()
  await box('new.h').check()
  await message('Wait in the loop')
  await button('Commit').click()
  await toast('Committed')
  assert.equal(git(root, 'show', '--format=', '--name-only', 'HEAD'), 'Blink.ino\nnew.h')
  // What was staged elsewhere still is.
  assert.equal(git(root, 'diff', '--cached', '--name-only'), 'staged.h')
  await button('Push 1').waitFor()
  await message('The rest')
  await button('Commit').click()
  await toast('Committed')
  await panel().getByText('No changes to commit.').waitFor()
  assert.equal(git(root, 'ls-files', 'motor.h'), '')
  await button('Push 2').click()
  await toast('Pushed to GitHub')
  assert.equal(git(hub, 'rev-parse', 'main'), git(root, 'rev-parse', 'HEAD'))
})

test('saves open files before committing', async () => {
  await page.locator('.view-line').first().click()
  await page.keyboard.type('// typed ')
  await answer(0)
  // An unrelated change makes the message box appear.
  await writeFile(join(root, 'new.h'), 'int again;\n')
  await refresh()
  await message('Typed in the editor')
  await button('Commit').click()
  await toast('Committed')
  // The app asked about the unsaved file, and Save was chosen, so it belongs in the commit.
  assert.match((await asked())[0].message, /Blink\.ino/)
  assert.equal(git(root, 'show', '--format=', '--name-only', 'HEAD'), 'Blink.ino\nnew.h')
  await button('Push 1').click()
  await toast('Pushed to GitHub')
  assert.match(git(hub, 'show', 'main:Blink.ino'), /typed/)
})

test('asks before committing passwords, and leaves the file alone on Cancel', async () => {
  await writeFile(join(root, 'arduino_secrets.h'), '#define PASS "x"\n')
  await writeFile(join(root, 'notes.txt'), '-----BEGIN OPENSSH PRIVATE KEY-----\n')
  await refresh()
  await box('arduino_secrets.h').check()
  await box('notes.txt').check()
  await message('Secrets')
  await answer(1)
  await button('Commit').click()
  await page.waitForFunction(() => !document.querySelector('.git .doing'))
  const [question] = await asked()
  assert.match(question.detail, /arduino_secrets\.h\nnotes\.txt/)
  assert.equal(git(root, 'status', '--porcelain'), '?? arduino_secrets.h\n?? notes.txt')
  assert.equal(await page.getByLabel('Commit message').inputValue(), 'Secrets')
  await unlink(join(root, 'arduino_secrets.h'))
  await unlink(join(root, 'notes.txt'))
})

test('a refused commit leaves new files untracked', async () => {
  const hook = join(root, '.git', 'hooks', 'pre-commit')
  await mkdir(join(root, '.git', 'hooks'), { recursive: true })
  await writeFile(hook, '#!/bin/sh\necho "Not today" >&2\nexit 1\n')
  await chmod(hook, 0o755)
  await writeFile(join(root, 'extra.h'), 'int extra;\n')
  await refresh()
  await box('extra.h').check()
  await message('Refused')
  await button('Commit').click()
  await toast('Not today')
  assert.equal(git(root, 'status', '--porcelain'), '?? extra.h')
  await unlink(hook)
  await unlink(join(root, 'extra.h'))
})

test('pulls new commits into the open file', async () => {
  git(temp, 'clone', '--quiet', 'https://github.com/you/blink.git', other)
  await writeFile(join(other, 'Blink.ino'), '// from elsewhere\nvoid setup() {}\nvoid loop() {}\n')
  await writeFile(join(other, 'fresh.h'), 'int fresh;\n')
  git(other, 'add', '.')
  git(other, 'commit', '--quiet', '-m', 'Elsewhere')
  git(other, 'push', '--quiet')
  await refresh()
  await button('Pull 1').click()
  await toast('You have the latest from GitHub')
  await page.locator('.view-line', { hasText: 'from elsewhere' }).waitFor()
  await page.getByRole('button', { name: 'Sketch', exact: true }).click()
  await page.locator('.file[title="fresh.h"]').waitFor()
  await page.getByRole('button', { name: 'Git', exact: true }).click()
})

test('never forces a push or a merge', async () => {
  await writeFile(join(other, 'fresh.h'), 'int fresher;\n')
  git(other, 'commit', '--quiet', '-am', 'Newer')
  git(other, 'push', '--quiet')
  const theirs = git(hub, 'rev-parse', 'main')
  await writeFile(join(root, 'new.h'), 'int mine;\n')
  await refresh()
  await button('Pull 1').waitFor()
  await message('Mine')
  await button('Commit and Push').click()
  await toast('GitHub has newer commits')
  assert.equal(git(hub, 'rev-parse', 'main'), theirs)
  await button('Pull 1').click()
  await toast('both have new commits')
  assert.equal(git(root, 'log', '-1', '--format=%s'), 'Mine')
  await shot('both')
  git(root, 'pull', '--quiet', '--no-rebase', '--no-edit')
  await refresh()
  await button('Push 2').click()
  await toast('Pushed to GitHub')
})

test('says when GitHub protects the branch', async () => {
  const hook = join(hub, 'hooks', 'pre-receive')
  await mkdir(join(hub, 'hooks'), { recursive: true })
  await writeFile(hook, '#!/bin/sh\necho "error: GH013: Repository rule violations found" >&2\nexit 1\n')
  await chmod(hook, 0o755)
  await writeFile(join(root, 'new.h'), 'int blocked;\n')
  await refresh()
  await box('new.h').waitFor()
  await message('Blocked')
  await button('Commit and Push').click()
  await toast('GitHub protects this branch')
  // The commit is kept, and can be pushed later.
  await button('Push 1').waitFor()
  await unlink(hook)
})

test('stops a push that hangs', async () => {
  const hook = join(hub, 'hooks', 'pre-receive')
  await writeFile(hook, `#!/bin/sh\ntouch "${join(temp, 'started')}"\nsleep 60\n`)
  await chmod(hook, 0o755)
  await button('Push 1').click()
  for (let tries = 0; !existsSync(join(temp, 'started')); tries++) {
    assert.ok(tries < 100, 'The push never started.')
    await page.waitForTimeout(100)
  }
  await button('Cancel').click()
  await page.waitForFunction(() => !document.querySelector('.git .doing'))
  assert.equal(await page.locator('.toast.error').count(), 0)
  await unlink(hook)
  await button('Push 1').click()
  await toast('Pushed to GitHub')
})

test('hides a password in an address that was saved elsewhere', async () => {
  git(root, 'remote', 'set-url', 'origin', 'https://me:token@github.com/you/blink.git')
  const state = await page.evaluate(() => window.embed.gitState())
  assert.equal(state.remote, 'https://github.com/you/blink.git')
  await button('Change the address').click()
  await page.getByLabel('GitHub address').fill('https://github.com/you/blink.git')
  await button('Save').click()
  await toast('Address saved')
  assert.equal(git(root, 'remote', 'get-url', '--all', 'origin').includes('token'), false)
})

test('refuses files that are not in the list', async () => {
  const failure = await page.evaluate(() => window.embed.gitCommit('Outside', ['../gitconfig']).then(() => null, String))
  assert.match(failure, /Check the list/)
})

test('works for a sketch inside a larger repository, and without Git', async () => {
  const inner = join(other, 'Inner')
  await mkdir(inner)
  await writeFile(join(inner, 'Inner.ino'), 'void setup() {}\nvoid loop() {}\n')
  await writeFile(join(other, 'fresh.h'), 'int outside;\n')
  const open = async (extra, look) => {
    const folder = await mkdtemp(join(temp, 'profile-'))
    const second = await launch(folder, inner, { ...env, ...extra })
    try {
      await second.page.getByRole('button', { name: 'Git', exact: true }).click()
      await look(second.page)
    } finally {
      await second.app.evaluate(({ app }) => app.exit(0)).catch(() => {})
    }
  }
  await open({}, async (view) => {
    await view.getByText('Part of the repository in').waitFor()
    assert.deepEqual(await view.locator('.git li').evaluateAll((all) => all.map((item) => item.querySelector('button').title)), ['Inner.ino'])
    await view.getByRole('checkbox', { name: 'Commit Inner.ino' }).check()
    await view.getByLabel('Commit message').fill('Inner')
    await view.locator('.git').getByRole('button', { name: 'Commit', exact: true }).click()
    await view.locator('.toast', { hasText: 'Committed' }).waitFor()
    assert.equal(git(other, 'show', '--format=', '--name-only', 'HEAD'), 'Inner/Inner.ino')
  })
  await open({ EMBED_GIT: join(temp, 'no-git') }, async (view) => {
    await view.getByText(/doesn't have Git yet/).waitFor()
  })
})
