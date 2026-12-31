# Embed Code Editor

Desktop editor for Arduino, ESP32, ESP8266 and Raspberry Pi Pico, and for Python on a Raspberry Pi. Electron, React, TypeScript and Monaco, with `arduino-cli` for builds. macOS first, then Windows, then Linux.

Read [ARCHITECTURE.md](ARCHITECTURE.md) before changing how parts work together. Update it when you do.

## Commands

```bash
npm run setup       # Once: downloads tools to vendor/ and the Uno package to .arduino/
npm run dev         # Run the app
npm run typecheck   # Types only
npm test            # Build, then run all tests
npm run dmg         # Make the universal Mac installer in dist/
```

- One test file: `npx electron-vite build && node --test tests/verify.test.mjs`. Tests run the built app in `out/`, so always build first.
- Open a sketch at start (development only): `EMBED_OPEN_SKETCH=/path/to/Sketch npm run dev`.
- There is no linter or formatter. Match the code around you: no semicolons, single quotes, two spaces.

## Git

- Never push unless asked. Being asked to commit doesn't include pushing.
- Never commit `vendor/`, `.arduino/`, `out/` or `dist/`.

## Rules

**Adding a request from the interface to the main process** takes four edits:
1. The type in `EmbedApi`, in `src/shared/api.ts`
2. `src/preload/index.ts`
3. A handler in `registerIpc()` in `src/main/index.ts`, which must call `assertTrusted(event)` first
4. The call, through `window.embed`

**Security**
- Keep `sandbox`, `contextIsolation` and `nodeIntegration: false` as they are.
- Treat everything from the interface as untrusted. Convert and check it in the main process.
- Sketch file access goes through `resolveInside()` in `sketch.ts`.
- Pass arguments to programs as arrays. Never build shell commands from text.

**Running arduino-cli**
- Take its path and environment from `arduinoTools()`. Without that environment it uses the person's own Arduino folders.
- Use `runCli`, `runJson` or `runWithProgress`. Anything else that starts it must wait for `setUpTools()`: on the first start, commands running at the same time break each other. Wrap anything that changes packages or libraries in `exclusive()`.
- Commands about boards need `sourceArgs()`.
- Use `targetBoard()` for anything that compiles, uploads or reads code, because it includes the board's options. `currentBoard()` has only the plain board ID.
- After changing boards, libraries or the list of sketch files, call `restartLanguage()`.
- Every program the app starts must stop when the window closes and when the app exits. See `closed` and `process.on('exit')` in `index.ts`.

**Raspberry Pi**
- `sketch.kind` is `python` for these projects. They have no board or build. Pyright gives suggestions and checks, through `python.ts`.
- Commands in `piPrograms.ts` are fixed text. Send everything that changes as JSON on their input, and never use a single quote in them.
- Never save, log or send back a password or the person's own SSH keys. Never send anything to a Pi whose fingerprint has changed.
- A program on the Pi must stop when the connection closes. Test changes with `fake-pi.mjs`.
- A Pico is a board, not one of these.
- Tabs of files on a Pi are named `pi:<id>/<path>`. Check with `fromPiTab()` before treating a tab's path as one in the sketch.
- `assets/python/gpiozero.pyi` describes gpiozero for suggestions. Check changes against the real library.
- Pyright ignores full paths in its settings file. Give it paths relative to that file.

**Git**
- Run Git only through `git()` or `must()` in `git.ts`. They remove settings such as `GIT_DIR`, stop Git from waiting for answers, and turn off `core.fsmonitor`, which a project could use to run a program.
- Never force a push, merge, or discard anyone's changes. Name the branch in full when pushing.
- Send file names as data with `--pathspec-from-file`, and only names that are in the current list.
- Remove passwords from addresses with `withoutPassword()` before they reach the interface.
- Tests need `GIT_CONFIG_GLOBAL` set to their own file, or they change the person's Git settings. A bare folder with `insteadOf` stands in for GitHub.
- It works on this computer only. Git on a Raspberry Pi and the side-by-side view aren't built yet.

**Interface**
- Icons: `lucide-react` only.
- Fonts: Fira Code for code, Open Sans for everything else, both from `assets/`.
- Colors: syntax colors only in `syntax.ts`, shared colors as variables at the top of `styles.css`. Give every color a light and a dark value with `light-dark()`, and check both themes.
- Keep the look minimal. Separate areas with slight differences in shade. Use lines rarely and keep them faint (`--divider`).
- Toast icons have no background.
- Text is plain and short, and says what to do next. No jargon.
- Results and errors appear as toasts, through `showSuccess` and `setError` in `App.tsx`.

**Adding a setting** takes three edits: its type, default and allowed values in `src/shared/preferences.ts`, its control in `Settings.tsx`, and the code that uses it. Read it with `preferences()` or `usePreferences()`. The main process refuses any value that isn't in `CHOICES`.

**Adding a board drawing** takes an entry in `src/renderer/src/boardPins.ts`. Check its numbers against `pins_arduino.h` in the board's package.

**Mac installer**
- `electron-builder.yml` decides what goes in. Packages that only the interface uses belong in `devDependencies`, because they are already built into `out/`.
- Programs and Pyright are in `Contents/Resources`, outside the archive. Find them with `app.isPackaged`, as `tools.ts` and `python.ts` do. The app can't change its own files.
- Every program inside must run on both Apple silicon and Intel. `setup-tools.mjs --universal` joins them.
- Add new software that ships in the app to `THIRD_PARTY.md`.

**Tests**
- Every feature and bug fix gets a test that uses the real app through `tests/launch.mjs`.
- Tests must not need the internet or a connected board. Use a local server or a stand-in, as `boards.test.mjs` and `devices.test.mjs` do. Never upload to a real device from a test: use `fake-uno.py`, as `upload.test.mjs` does.
- Give each test file its own temporary folder, and remove it afterwards.
- Look at a screenshot after changing the interface. Many tests save one when a `SCREENSHOT_…` variable is set to a file path.

## Traps

- **Monaco load order:** `import 'monaco-editor/features/register.all.js'` must stay the first import in `src/renderer/src/language.ts`. If a language is registered earlier, the suggestion list silently never opens.
- **Language server edits:** always send edits with a range. It crashes on a full-text change.
- **Language server files:** open files with the text on disk, then send unsaved changes as an edit. Otherwise its positions are wrong.
- **Line numbers:** the language server counts from 0, Monaco from 1.
- **Preload** must be built as CommonJS, because it is sandboxed.
- **Full screen:** the CSS `display-mode: fullscreen` query doesn't work in Electron. Use `data-fullscreen` on the root element.
- **Tabs** hold Monaco models in a ref in `App.tsx`, not in React state. Call `refresh()` after changing them.
- **Stopping programs:** arduino-cli starts upload tools in a process group of their own, so stopping its group misses them. Use `stopTree()` in `processes.ts`.
- **Failed uploads:** arduino-cli writes its JSON report to stderr, not stdout.
- **Serial Monitor:** `arduino-cli monitor` quits when its input closes, and can't open virtual ports because they have no modem signals. Tests use `fake-monitor.py`.
- **One program per port:** anything else that uses a board's port must call `reservePort()` first and `releasePort()` after, as uploading does.
- **USB names:** CP210x, CH340 and FTDI are USB chips, not boards. Use `deviceName()` in text, and `device.known` to tell whether the name is the board's.
- **Upload ports:** don't pass `--protocol`. arduino-cli then refuses ports it hasn't detected, including the simulated board.
- **`npm run dev`:** changes in `src/main` and `src/preload` need a restart. Changes to `.ts` and `.tsx` files in `src/renderer` can reload the page and lose unsaved text in the open sketch, so check before editing while someone is using the app.
- **Large downloads:** arduino-cli's network timeout covers the whole file, not just connecting, so installs go through `runWithProgress`, which raises it.
- **Compiler warnings:** files that were already compiled don't show warnings again. See `useWarnings()` in `build.ts`.
- **End of file in tests:** `Control+End` does nothing on a Mac. Use `Meta+ArrowDown` there.
- **Memory use:** the ESP8266 package prints its sizes as text instead of reporting them. See `memory()` in `build.ts`.
- **Unknown processors:** clangd reads nothing if a board's flags name a processor it doesn't know. `language.ts` removes `-mtune` for this, through a `.clangd` file in its run folder.
- **New Picos:** they have no serial port. Their device has `drive: true`.
- **Terminal:** node-pty's `spawn-helper` arrives without permission to run. `terminal.ts` sets it. xterm.js uses the class name `terminal`, so ours is `shell`.
- **Focus in terminal tests:** click `.shell` before typing if a button was clicked last.

## Not built yet

Go to Definition, debugger, Git on a Raspberry Pi, comparing a file with its last commit, and installers for Windows and Linux. The debugger has a placeholder view in `App.tsx`. Don't describe them as working.
