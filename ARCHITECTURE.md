# Architecture

How Embed Code Editor is put together, and why. For setup and commands, see the [README](README.md). Rules for AI agents are in [CLAUDE.md](CLAUDE.md).

## Overview

Embed Code Editor is an Electron app. The interface never touches files or runs programs itself. It asks the main process, which does the work and runs three outside tools.

```mermaid
flowchart TD
  UI["Interface (src/renderer)<br/>React and Monaco"]
  Bridge["Bridge (src/preload)<br/>window.embed"]
  Main["Main process (src/main)<br/>files, builds, boards, libraries, devices"]
  CLI["arduino-cli"]
  LS["Arduino Language Server"]
  Clangd["clangd"]
  UI <--> Bridge
  Bridge <--> Main
  Main --> CLI
  Main <-->|SSH| Pi["Raspberry Pi"]
  Main <--> LS
  LS <--> Clangd
  LS --> CLI
```

| Tool | Used for |
|---|---|
| [arduino-cli](https://github.com/arduino/arduino-cli) | Compiling, uploading, board packages, libraries, finding connected boards |
| [Arduino Language Server](https://github.com/arduino/arduino-language-server) | Code suggestions. It turns a sketch into C++ that clangd can read |
| [clangd](https://github.com/clangd/clangd) | The C++ analysis behind the suggestions |

## The code

### Main process: `src/main`

| File | Responsibility |
|---|---|
| `index.ts` | The window, the menu, app start and exit, and every request from the interface |
| `sketch.ts` | Opening, creating, renaming, deleting, reading and saving sketch files and folders, and reading the Git branch |
| `build.ts` | Verify and Upload: runs one at a time, and turns the result into problems, memory use and advice |
| `processes.ts` | Stops a program and everything it started |
| `cli.ts` | Runs arduino-cli, reports progress, and allows only one board or library change at a time |
| `boards.ts` | Board packages, package addresses, the chosen board and its options |
| `libraries.ts` | Library search, install, ZIP import and removal |
| `catalog.worker.ts` | Reads Arduino's 60 MB library list on a separate thread, so the app doesn't freeze |
| `serial.ts` | The Serial Monitor's connection to the board |
| `devices.ts` | Watches for boards being plugged in and unplugged |
| `detect.ts` | Asks a connected board what it is |
| `runner.ts` | Runs one build, upload or detection at a time, and stops it |
| `pi.ts`, `piPrograms.ts` | Connects to a Raspberry Pi and runs Python projects, and the helper programs that run there |
| `language.ts` | Runs the language server and exchanges messages with it |
| `tools.ts` | Where the outside tools and their data are, in development and in a released app |
| `settings.ts` | The chosen board, changed board options, added package addresses, added Raspberry Pis and what was changed in Settings, saved in `settings.json` |
| `piFiles.ts` | Reads and changes files on a Raspberry Pi |
| `git.ts` | Runs Git for the sketch's folder: changes, set-up, commit, push and pull |
| `python.ts` | Checks Python with Pyright, and holds its settings |
| `terminal.ts` | Runs the person's shell for the console's Terminal |
| `storage.ts` | Measures the space board packages and downloads use, and clears the downloads |

### Bridge: `src/preload` and `src/shared`

`src/shared/api.ts` defines `EmbedApi`, the complete list of what the interface can ask for. `src/preload/index.ts` provides it as `window.embed`. `src/shared/preferences.ts` lists every setting, its default and its allowed values.

### Interface: `src/renderer/src`

| File | Responsibility |
|---|---|
| `App.tsx` | The layout, open tabs, saving, Verify, Upload, Run, and the console |
| `Boards.tsx`, `Libraries.tsx`, `Devices.tsx` | The views in the left pane |
| `Files.tsx` | The sketch's files and folders, and the box for naming them |
| `Visualization.tsx` | Draws the chosen board and the variables on its pins |
| `boardPins.ts`, `BoardArt.tsx` | The pins of each board that has a drawing, and the drawing itself |
| `pinUses.ts`, `pythonPins.ts` | Find which variable uses which pin, in Arduino code and in Python |
| `PiFiles.tsx` | File Explorer, with the chosen Pi's files |
| `Git.tsx` | Git, with the changed files, the commit message and the buttons to push and pull |
| `Pis.tsx` | The list of Raspberry Pis in Devices, and the form that adds one |
| `Settings.tsx`, `preferences.ts` | The Settings pop-up, and the current settings for the rest of the interface |
| `task.tsx` | Progress and Cancel for installs, shared by Boards and Libraries |
| `SerialMonitor.tsx`, `serial.ts` | The Serial Monitor, and the log it shows |
| `Terminal.tsx` | The console's Terminal, drawn by xterm.js |
| `Resizer.tsx`, `StatusBar.tsx`, `Toasts.tsx` | The draggable edges of the console and the left pane, the bottom bar and the messages |
| `monaco.ts` | The editor, its theme, Arduino syntax and problem underlines |
| `language.ts` | Connects the language server to the editor: suggestions, hints, hover and errors while typing |
| `fileTypes.ts` | Which language colors other files, such as JSON and shell scripts |
| `syntax.ts` | Syntax colors |
| `styles.css` | All other styling. Shared colors are variables at the top |

## How the main features work

### Verify

1. The interface saves every open file, because the compiler reads from disk.
2. `build.ts` runs `arduino-cli compile --json` for the chosen board.
3. Errors are matched to files in the sketch, so clicking one opens the right line. A missing header is matched to a library you can install.
4. Stopping ends arduino-cli and every compiler it started.

Builds are kept in the app's data folder, one per sketch and board, so the next one is faster. Nothing is written into the sketch.

### Upload and Run

Run and Upload do the same work: verify, then send. Run is the button for this. While it works, the toolbar shows the current step and a Stop button instead. Verify and Upload are in the Sketch menu.

1. The sketch is compiled first, exactly as for Verify. If that fails, nothing is sent.
2. `arduino-cli upload` sends the result to the chosen device. It runs the right tool for the board, such as avrdude or esptool.
3. Familiar errors are explained in plain words. The tool's own text is always in Output.

Flush clears the board. It uploads a sketch from the app's data folder that does nothing except empty the EEPROM, because an Uno's bootloader can't. ESP packages have an "erase all flash" board option, so for those boards Flush turns it on for that one upload. A Pico keeps files stored in its flash. The open sketch isn't saved or changed.

If one board is connected, it is used automatically. A USB device that isn't recognized as a board is never chosen automatically, because it could be something else, such as a monitor or a phone. The person has to choose it in Devices.

### Serial Monitor

1. `arduino-cli monitor` opens the port, and `src/main/serial.ts` passes its text to the interface in small batches.
2. The interface keeps the last 20,000 lines and shows the last 1,000. Filter keeps lines that start with a text. Search highlights text without hiding anything.
3. An upload needs the same port, so the monitor lets go of it first and connects again afterwards.
4. If the board is unplugged, the monitor waits and connects again when it comes back.

The monitor connects by itself when its tab is opened, unless the person pressed Disconnect. After an upload, the tab opens if the sketch calls `Serial.begin`.

arduino-cli doesn't report when a port has opened. The app shows "Connected" when the first text arrives, or after 1.5 seconds without an error.

### Files on a Raspberry Pi

File Explorer, in the left bar, shows the home folder of the Pi chosen in Devices. `piFiles.ts` reads and changes it over SFTP, on one connection to the chosen Pi that stays open while the window is. That connection also turns the Pi's circle green. If it is lost, the app tries again every 15 seconds, but not after the Pi refused the key or turned out to be another computer. Folders are read when they are opened.

A file opens in a normal tab, named `pi:<id>/<path>` inside the app so it can't be mixed up with one in the sketch. Saving writes straight to the Pi. Builds and Run don't save or use these files, and the language server doesn't read them. Hidden files are left out, and paths can't leave the home folder, except through a link that is already there. A Pi has no Trash, so deleting asks first and only takes files and empty folders.

### Git

Git, in the left bar, works on the open sketch's folder through the `git` program already on the computer, found by `git.ts`. The app has no Git of its own and never asks for a GitHub password: signing in is left to that Git. The list is read when the panel opens, after files are saved, and every few seconds while it is visible, because Git can also be used in the Terminal.

A commit holds exactly the chosen files as they are on the disk, whatever else is staged. New files that look like passwords or keys, and files over 100 MB, are asked about first. A push names the branch in full, so no setting can make it force anything or push other branches. A pull only goes ahead when nothing has to be merged. Afterwards `App.tsx` reads the open files again, except those with unsaved text.

### Terminal

The shell starts in the open sketch's folder when the Terminal tab is first opened, and keeps running behind the other tabs. Opening another sketch doesn't move it, because something could be running in it. The button beside Copy ends it and starts a new one in the current folder. Everything started from it stops when the window closes.

### Boards and libraries

- arduino-cli does the installing. Only one change can run at a time, and not during a build.
- ESP32, ESP8266 and Raspberry Pi Pico package addresses are built in. Others can be added.
- Board options come from `arduino-cli board details`. Only those changed from the default are saved, for each board. They are added to the end of the board's ID, so compiling, uploading and code suggestions all use them. Options that an updated package no longer has are dropped.
- Library search works from Arduino's downloaded list, so it is instant and works offline. Results are ranked by name match, whether the library is official, and how many others need it.
- Removed libraries go to the Trash.

### Devices

arduino-cli runs in the background and reports each port as it appears or disappears. If it stops, it is started again after three seconds. Boards that no installed package recognizes get a likely name from their USB vendor ID.

A new Raspberry Pi Pico has no serial port. It appears as a USB drive, which its package reports as a port named `UF2_Board`. The app can upload to it, but the Serial Monitor has to wait until a sketch gives it a serial port.

### Raspberry Pi

A folder with an `.ino` file is an Arduino sketch. One without, but with a `.py` file, is a Python project, and it runs on a Raspberry Pi over SSH instead of a board.

1. **Adding a Pi:** the app connects with the person's password, or without one with the keys that `ssh` would use, and adds its own key, which it uses from then on. It also remembers the Pi's identity, and refuses to send anything if another computer answers at that address.
2. **Running:** the project's files go to `~/embed/<project>` on the Pi, and `main.py` starts there. Files deleted from the project are deleted there too. Files that the program made are kept.
3. **Stopping:** a small helper on the Pi starts the program and watches the connection. When the connection closes, because of Stop, a lost network or the app closing, it interrupts the program as Control+C would, so the program can switch its pins off. It ends the program after three seconds.

The commands sent to the Pi never change. Names, files and keys go in as JSON on their input, so they can't become part of a command. Programs can't read typed input yet.

Pyright gives suggestions and marks mistakes while typing. It also checks all files for Verify, and before Run sends anything. Only code that Python can't read stops a run. A name that isn't defined is a warning, and a library that isn't found isn't mentioned, because libraries are on the Pi and can't be seen from here. Pyright only reads code, and neither runs nor needs Python on this computer. It knows `RPi.GPIO`, and `assets/python/gpiozero.pyi` describes gpiozero to it.

### Code suggestions

1. One language server runs for the open sketch and the chosen board.
2. When a file is opened, the server gets its saved text, followed by any unsaved changes. After that, each edit is sent as you type.
3. The editor asks for suggestions, hints and hover details, and the main process passes the questions on.
4. The server sends the errors it finds after each change. They are shown after half a second without typing, and disappear as soon as they are fixed.

The compiler's errors replace these after Verify or Run, until the file is edited again. Compilers report a missing semicolon at the next word, so `src/shared/semicolon.ts` moves it to the line that needs it.

The server reads boards, libraries and the list of files only when it starts. The app therefore restarts it when any of those change. It also restarts after a crash. After three crashes within a minute it stays off, and the status bar says why.

### Detecting a board

A board with a USB ID of its own names itself. Many others only show their USB chip, such as CP210x, so the app asks the processor: first with the ESP package's `esptool`, then with `avrdude` for an Uno. This restarts the board but writes nothing. It finds the chip, not the exact model, so the app chooses a general board for that chip.

When an AVR board is chosen and the device could be an ESP board, Run and Flush ask first and stop if it is one. Names are forgotten when the device is unplugged.

### Visualization

It reads the text of all files in the sketch, with unsaved changes, and looks for calls such as `pinMode` and `digitalWrite`, objects from common libraries, and variables with "pin" in their name. It follows variables and `#define` to a number, but doesn't run the code, so pins that are worked out while running don't show. To add a board, add its pins to `boardPins.ts` and check the numbers against `pins_arduino.h` in its package.

### Settings

Each change is checked and saved by the main process, then used at once. The interface reads the settings before it is first drawn. The theme sets Electron's `nativeTheme`, which decides the page's light or dark mode, the menus and the window frame. When suggestions and errors while typing are both off, the language server doesn't run.

### Closing with unsaved changes

The interface tells the main process whenever there are unsaved changes. Closing the window then pauses while the interface asks about each file.

## Where data is kept

| What | In development | In a released app |
|---|---|---|
| Outside tools | `vendor/` | Inside the app |
| Board packages and libraries | `.arduino/` | The app's data folder |
| Settings, builds, build cache and the key for Raspberry Pis | The app's data folder | The app's data folder |
| Panel layout | Browser storage in the app's data folder | Browser storage in the app's data folder |

`vendor/` and `.arduino/` are created by `npm run setup` and are not in Git. The app doesn't use or change an existing Arduino IDE installation.

The "released app" column describes what `tools.ts` expects. Packaging itself is not set up yet.

## Security

Sketches, libraries and package lists can come from strangers, so the interface has few powers of its own.

- It runs sandboxed, without access to Node.js, and can only use `window.embed`.
- The main process accepts requests only from the app's own page.
- The Terminal is the exception to limited powers: what is typed there runs as the person. Only the app's own page can type into it, so nothing from a sketch, library or package list may ever be shown as HTML.
- File access is limited to the open sketch, including through symbolic links.
- Library names must be in Arduino's list, ports must belong to a connected device, and board and package IDs must have the right form, before they reach a command.
- Passwords for a Raspberry Pi are used once and never saved. The app's key is readable only by the person's own account, and never reaches the interface.
- Built versions have a content policy that blocks outside scripts. The app never navigates away from its own page, and only `https` links and the contact address open, outside the app.
- Downloads made by `npm run setup` are checked against checksums in the script.

## Tests

The tests start the real built app and use it as a person would, with [Playwright](https://playwright.dev). Compiling, uploading and code suggestions use the real tools. Uploads go to a simulated Arduino Uno (`tests/fake-uno.py`) on a virtual serial port. The Serial Monitor's tool can't open virtual ports, so `tests/fake-monitor.py` stands in for it. Board and library downloads come from a small local server, and a script stands in for USB boards. `tests/fake-pi.mjs` is an SSH server that stands in for a Raspberry Pi. No hardware is needed.

## Decisions

| Decision | Reason |
|---|---|
| Electron | One codebase for macOS, Windows and Linux, and Monaco runs in it directly |
| arduino-cli | It has the same build and package system as Arduino IDE |
| Arduino Language Server | Sketches aren't plain C++, and it already handles the difference |
| Pyright for Python | Fast, needs no Python on the computer, and speaks the same protocol as the Arduino server |
| `node-pty` and xterm.js for the Terminal | The same parts that VS Code uses, and a real terminal can't be made without a native module |
| `ssh2` instead of the system's `ssh` | It can take a password once without a terminal, and works the same on Windows |
| Tools ship with the app, board packages are downloaded | Works right after installing, without including gigabytes of compilers |
| Plain CSS and React state | The app is small enough not to need a styling or state library |

## Not built yet

- Go to Definition
- Breakpoint debugger
- Installers

Development and testing have been on macOS with Apple Silicon. There is code for Windows and Linux, but it has not been tested there. Code suggestions have been tested only with Arduino Uno, and uploading and the Serial Monitor only with a simulated one. Running on a Raspberry Pi has been tested only with a stand-in.

Arduino Language Server is licensed under AGPL-3.0 and arduino-cli under GPL-3.0. Check what both require before releasing an app that includes them.

## The Mac installer

`npm run dmg` builds the app, gets the Intel and Apple silicon versions of arduino-cli and Arduino Language Server, and joins each pair into one program. clangd comes that way already. electron-builder then makes one app for both kinds of Mac, signs it and puts it in a DMG. If there is a saved Apple sign-in, Apple checks it too.

The installed app keeps its settings and board packages in `~/Library/Application Support/Embed Code Editor`, apart from the ones used by `npm run dev`. It comes without board packages. On the first start, one arduino-cli command downloads the board lists, and everything else that uses arduino-cli waits for it.
