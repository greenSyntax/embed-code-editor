<img src="build/icon.png" width="96" alt="">

# Embed Code Editor

[![Tests](https://github.com/greenSyntax/embed-code-editor/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/greenSyntax/embed-code-editor/actions/workflows/test.yml)

A desktop code editor for Arduino, ESP32, ESP8266 (NodeMCU) and Raspberry Pi Pico boards. It is built with Electron, React and Monaco, and uses [arduino-cli](https://github.com/arduino/arduino-cli) to compile sketches and manage boards and libraries. It can also run Python projects on a Raspberry Pi over Wi-Fi.

> **Early development.** You can write, compile and upload sketches today. Uploading has been tested with an Arduino Uno. ESP32, ESP8266 and Raspberry Pi Pico sketches compile, but uploading to them hasn't been tested on real boards yet. Running Python has been tested with a simulated Raspberry Pi, not a real one. Only connecting has been tried on a real Pi 4.

![A sketch compiled for Arduino Uno, with its flash and RAM use](docs/verify.png)

![Code suggestions for Serial.print](docs/suggestions.png)

## What works

- **Editor:** create, open and rename sketches, add files of any type and folders with the + button, right-click one to rename or delete it, edit in tabs, search files, and syntax colors for Arduino/C++, Python, JSON, shell scripts, YAML, Markdown, INI, HTML, CSS, JavaScript and TypeScript
- **Code suggestions:** completions, function hints and hover details for the chosen board, your libraries and your own code
- **Verify:** compile a sketch without a board (⌘R), jump to errors, and see flash and RAM use
- **Run:** verify and upload with one button, and see the current step
- **Flush:** clear the board without changing your code. Arduino AVR boards lose the program and EEPROM, ESP boards lose everything in flash, and a Pico loses the program but keeps stored files
- **Upload:** send a sketch to the connected board, with help when it doesn't work
- **Serial Monitor:** connects by itself after Run. Read and send messages, filter lines by how they start, search, and copy or save the log
- **Connections:** a green circle shows what is connected, with a USB or Wi-Fi logo for how
- **Files on the Raspberry Pi:** browse its home folder in File Explorer, and open, edit, save, add, rename and delete files there
- **Git:** see changed and new files, choose what to commit, push to GitHub and pull from it. Works with projects on this computer, using the Git and sign-in it already has
- **Terminal:** your own shell in the sketch's folder, next to Output and Problems (⌃`)
- **Boards:** install, update and remove board packages, or add a manufacturer's own package address
- **Board options:** change settings such as flash size, partitions or processor for the chosen board
- **Raspberry Pi:** write Python for a Pi Zero W, 3, 4, 5 or similar. Suggestions and mistakes appear while you type. Run sends the project over Wi-Fi and shows what it prints, and errors link to the line
- **Libraries:** search, install, update and remove libraries, or import a ZIP file
- **Visualization:** a drawing of your board that shows which variable in the sketch uses each pin. Has drawings of the Uno, Nano, NodeMCU, ESP32 (38 pins), Pico and the Raspberry Pi's 40 pins
- **Settings:** dark, light or system theme, font size, tab size, word wrap, automatic saving, code help, compiler warnings, Serial Monitor defaults, and clearing leftover downloads (⌘,)
- **Devices:** see USB boards as they are plugged in and unplugged
- **Detect board:** find out which board is connected and choose it, without knowing its name. Run and Flush also stop if an ESP board is connected but an Arduino is chosen

## Planned

- Library examples and older library versions
- Go to Definition
- Breakpoint debugger
- Installers for Windows and Linux

## Install on a Mac

1. Download the DMG from [Releases](https://github.com/greenSyntax/embed-code-editor/releases). One file works on both Apple silicon and Intel Macs, with macOS 13 or newer.
2. Open it and drag Embed Code Editor to Applications.
3. Open the app. The first time, macOS says it can't check it, because Apple hasn't reviewed this version. Close that message, open System Settings, Privacy & Security, and press Open Anyway.
4. Go to Boards and install the package for your board.

On Apple silicon, Arduino Uno, Nano and Mega boards also need Rosetta. If a build says it's missing, run `softwareupdate --install-rosetta` in Terminal.

## Use a Raspberry Pi

1. Set up the Pi with [Raspberry Pi Imager](https://www.raspberrypi.com/software/). Choose a user name and password, add your Wi-Fi, and turn on SSH.
2. In the app, choose File, New Python Project.
3. Open Devices and press Add Raspberry Pi. Enter the Pi's address, usually `raspberrypi.local`, with its user name and password. If you already sign in with an SSH key, leave the password empty.
4. Press Run. The app runs `main.py`.

The password is used once and isn't saved. The app adds its own key to the Pi instead, and takes it off when you remove the Pi from the list. The project is copied to the `embed` folder in the Pi's home folder. The original Pi Zero, without a W, has no Wi-Fi.

## Run it from source

Development happens on macOS with Apple Silicon. Windows and Linux are planned and have not been tested.

You need [Node.js](https://nodejs.org) 22.12 or newer.

```bash
git clone https://github.com/greenSyntax/embed-code-editor.git
cd embed-code-editor
npm install
npm run setup
npm run dev
```

`npm run setup` downloads Electron, arduino-cli, [Arduino Language Server](https://github.com/arduino/arduino-language-server) (AGPL-3.0) and [clangd](https://github.com/clangd/clangd), checks them against known checksums, and installs the Arduino AVR package (Uno, Nano, Mega). The tools and package use about 820 MB inside the project folder, besides Electron. Other boards can be installed from the Boards screen. They need more space: about 7 GB for ESP32, 1.7 GB for Raspberry Pi Pico and 450 MB for ESP8266. ESP32 also needs Python 3.

On Apple Silicon Macs, the Arduino AVR compiler needs Rosetta:

```bash
softwareupdate --install-rosetta
```

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Runs the app and reloads it as you edit |
| `npm run build` | Checks types and builds the app into `out/` |
| `npm test` | Builds the app and runs the tests. Needs `npm run setup` first, and Python 3 |
| `npm run dmg` | Makes the Mac installer in `dist/` |
| `npm run icon` | Redraws the app icon from `assets/Images` |

## Make the Mac installer

`npm run dmg` makes one DMG for both kinds of Mac. It needs a Developer ID Application certificate in your keychain. To have Apple check the app too, so that other Macs open it without a warning, save your Apple sign-in once:

```bash
xcrun notarytool store-credentials embed-code-editor
```

## Project layout

| Folder | Contents |
|---|---|
| `src/main` | Files, builds, boards, libraries and device detection |
| `src/preload` | The limited set of actions the interface may use |
| `src/renderer` | The interface |
| `src/shared` | Types used by all three |
| `tests` | Tests that drive the real app |

Syntax colors are in `src/renderer/src/syntax.ts`.

[ARCHITECTURE.md](ARCHITECTURE.md) explains how the parts work together. [CLAUDE.md](CLAUDE.md) has the rules for AI agents.

## Contributing

Bug reports, ideas and code are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Copyright (C) 2026 greenSyntax

Embed Code Editor is free software under the [GNU General Public License v3.0](LICENSE). You can use, change and share it. If you distribute it, changed or not, you must make its source available under the same license. It comes with no warranty.

## Third-party software

These keep their own licenses.

- Fira Code and Open Sans are included under the SIL Open Font License. See the `OFL.txt` file beside each font.
- The setup script downloads these. They are not included here: arduino-cli (GPL-3.0), Arduino Language Server (AGPL-3.0) and clangd (Apache-2.0 with LLVM exceptions).
