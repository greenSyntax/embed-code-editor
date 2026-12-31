import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { LucideIcon } from 'lucide-react'
import {
  Bug, ChevronDown, CircleAlert, Copy, Cpu, Eraser, File, FileChartLine, FileCode, FolderOpen, FolderTree, GitBranch, LibraryBig, LoaderCircle, PanelBottom, PanelLeftClose, PanelLeftOpen, PanelRight, Pencil, Play, Plug, Plus, RotateCcw, Search, Server, Settings as Gear, Square, TriangleAlert, Usb, Wifi, X
} from 'lucide-react'
import type {
  DetectedBoard,
  BoardsState, BuildResult, Device, DeviceState, LibrariesState, MemoryUse, MenuCommand, Problem, Sketch
} from '../../shared/api'
import { fromPiTab, type PisState } from '../../shared/pi'
import appIcon from '../../../build/icon.png'
import { Boards } from './Boards'
import { Devices, deviceName, shortPort, uploadTarget } from './Devices'
import { fileName, Files, type NewName, type Renaming } from './Files'
import { Git } from './Git'
import { Libraries } from './Libraries'
import { PaneResizer, Resizer } from './Resizer'
import { languageStatus, onLiveProblems, renameModel } from './language'
import { PiFiles } from './PiFiles'
import { PiLight, Pis } from './Pis'
import { PI_BOARD } from './boardPins'
import { preferences, usePreferences } from './preferences'
import { SerialMonitor } from './SerialMonitor'
import { Settings } from './Settings'
import { StatusBar } from './StatusBar'
import { Terminal } from './Terminal'
import { Visualization } from './Visualization'
import { Toasts, type Toast } from './Toasts'
import { addIncludes, createEditor, createModel, isPython, isSource, languageOf, markProblems, type editor } from './monaco'

interface Tab {
  path: string
  model: editor.ITextModel
  savedVersion: number
  view: editor.ICodeEditorViewState | null
}

type Panel = 'sketch' | 'devices' | 'explorer' | 'git' | 'boards' | 'libraries' | 'pins' | 'debugger'

const PANELS: { id: Panel; label: string; icon: LucideIcon; empty: string }[] = [
  { id: 'sketch', label: 'Sketch', icon: FileCode, empty: '' },
  { id: 'devices', label: 'Devices', icon: Plug, empty: '' },
  { id: 'explorer', label: 'File Explorer', icon: FolderTree, empty: '' },
  { id: 'git', label: 'Git', icon: GitBranch, empty: '' },
  { id: 'boards', label: 'Boards', icon: Cpu, empty: '' },
  { id: 'libraries', label: 'Libraries', icon: LibraryBig, empty: '' },
  { id: 'pins', label: 'Visualization', icon: FileChartLine, empty: '' },
  { id: 'debugger', label: 'Debugger', icon: Bug, empty: 'Breakpoint debugging is planned for after the first release.' }
]

/** Panels that use the search box for themselves. Elsewhere it searches the sketch's files. */
const SEARCHES: Partial<Record<Panel, string>> = { boards: 'Search boards', libraries: 'Search libraries' }

const OUTPUT_TABS = ['Output', 'Problems', 'Serial Monitor', 'Terminal'] as const

const memoryText = (label: string, { used, max }: MemoryUse): string =>
  `${label} ${used.toLocaleString()} of ${max.toLocaleString()} bytes (${Math.round((used / max) * 100)}%)`

const STAGES = { verifying: 'Verifying…', uploading: 'Uploading…', flushing: 'Flushing…', sending: 'Sending…', running: 'Running…' }

function statusText({ status, upload, flushed, wrongBoard, program }: BuildResult): string {
  if (program) return { ok: 'Finished', failed: 'Program failed', stopped: 'Stopped' }[status]
  if (wrongBoard) return 'Wrong board'
  if (flushed) return { ok: 'Flushed', failed: 'Flush failed', stopped: 'Stopped' }[upload?.status ?? status]
  if (upload) return { ok: 'Uploaded', failed: 'Upload failed', stopped: 'Stopped' }[upload.status]
  return { ok: 'Verified', failed: 'Build failed', stopped: 'Stopped' }[status]
}

/** A tab's name in text. Files on a Pi say so. */
const tabName = (path: string): string => {
  const onPi = fromPiTab(path)
  return onPi ? `${onPi.path} on the Raspberry Pi` : path
}
const isUnsaved = (tab: Tab): boolean => tab.model.getAlternativeVersionId() !== tab.savedVersion

/** Electron prefixes errors from the main process; show only the part meant for people. */
const messageOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+': (\w*Error: )?/,
    ''
  )

export function App(): React.JSX.Element {
  const [sketch, setSketch] = useState<Sketch | null>(null)
  const [paths, setPaths] = useState<string[]>([])
  const [active, setActive] = useState<string | null>(null)
  const [unsaved, setUnsaved] = useState<string[]>([])
  const [panel, setPanel] = useState<Panel>('sketch')
  const [output, setOutput] = useState<(typeof OUTPUT_TABS)[number]>('Output')
  // Starts with the first look at it, then keeps running behind the other tabs.
  const [terminalUsed, setTerminalUsed] = useState(false)
  if (output === 'Terminal' && !terminalUsed) setTerminalUsed(true)
  const terminalText = useRef<(() => string) | null>(null)
  const restartTerminal = useRef<(() => void) | null>(null)
  /** Goes up when Git may have moved to another branch. */
  const [gitChange, setGitChange] = useState(0)
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState<NewName | null>(null)
  /** The file being renamed, and the name typed so far. */
  const [renaming, setRenaming] = useState<Renaming | null>(null)
  const [menuFile, setMenuFile] = useState<string | null>(null)
  /** The name being typed for the sketch, or null when it isn't being renamed. */
  const [newName, setNewName] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(true)
  const [consoleSide, setConsoleSide] = useState<'bottom' | 'right'>(() =>
    localStorage.getItem('console-side') === 'right' ? 'right' : 'bottom'
  )
  const [paneHidden, setPaneHidden] = useState(() => localStorage.getItem('pane-hidden') === 'yes')
  const [toasts, setToasts] = useState<Toast[]>([])
  const nextToast = useRef(0)

  const addToast = useCallback((kind: Toast['kind'], text: string, action?: Toast['action']) => {
    const toast = { id: nextToast.current++, kind, text, action }
    setToasts((all) => [...all.slice(-2), toast])
  }, [])
  const dismissToast = useCallback((id: number) => setToasts((all) => all.filter((toast) => toast.id !== id)), [])
  const showSuccess = useCallback((text: string) => addToast('success', text), [addToast])
  /** Shows one error at a time. Null clears it. */
  const setError = useCallback((text: string | null, action?: Toast['action']) => {
    setToasts((all) => (all.some((toast) => toast.kind === 'error') ? all.filter((toast) => toast.kind !== 'error') : all))
    if (text) addToast('error', text, action)
  }, [addToast])
  const [boards, setBoards] = useState<BoardsState | null>(null)
  const [libraries, setLibraries] = useState<LibrariesState | null>(null)
  const [ports, setPorts] = useState<DeviceState>({ devices: [], error: null })
  const [port, setPort] = useState(() => localStorage.getItem('port'))
  const target = uploadTarget(ports.devices, port)
  const choosePort = useCallback((address: string) => {
    setPort(address)
    localStorage.setItem('port', address)
  }, [])
  const [stage, setStage] = useState<keyof typeof STAGES | null>(null)
  const [result, setResult] = useState<BuildResult | null>(null)
  const [pis, setPis] = useState<PisState>({ pis: [], chosen: null, online: null })
  const pi = pis.pis.find((item) => item.id === pis.chosen) ?? null
  const piOnline = pi !== null && pi.id === pis.online
  /** What the program on the Pi has printed so far. */
  const [programText, setProgramText] = useState('')

  const host = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const code = useRef<editor.IStandaloneCodeEditor | null>(null)
  const [codeEditor, setCodeEditor] = useState<editor.IStandaloneCodeEditor | null>(null)
  // Tabs hold Monaco models, so they live outside React state.
  const tabs = useRef(new Map<string, Tab>())
  const current = useRef<string | null>(null)
  const busy = useRef(false)
  // Changes with every build or sketch switch, so a late result can be ignored.
  const buildId = useRef(0)
  const buildActive = useRef(false)
  const uploading = useRef(false)

  const refresh = useCallback(() => {
    const all = [...tabs.current.values()]
    const changed = all.filter(isUnsaved).map((tab) => tab.path)
    setPaths(all.map((tab) => tab.path))
    setUnsaved((before) => (before.join('\n') === changed.join('\n') ? before : changed))
    window.embed.setUnsaved(changed.length > 0)
  }, [])

  /** Opens a view, bringing the list back if it is hidden. */
  const openPanel = useCallback((next: Panel) => {
    setPanel(next)
    setPaneHidden(false)
  }, [])
  const [settingsOpen, setSettingsOpen] = useState(false)
  const focusBefore = useRef<Element | null>(null)
  const openSettings = useCallback(() => {
    setSettingsOpen((open) => {
      if (!open) focusBefore.current = document.activeElement
      return true
    })
  }, [])
  const closeSettings = useCallback(() => {
    // Nothing behind the pop-up can have the focus until it is gone.
    flushSync(() => setSettingsOpen(false))
    if (focusBefore.current instanceof HTMLElement) focusBefore.current.focus()
  }, [])
  const togglePane = useCallback(() => setPaneHidden((hidden) => !hidden), [])
  useEffect(() => localStorage.setItem('pane-hidden', paneHidden ? 'yes' : 'no'), [paneHidden])

  const showResult = setResult
  const { autoSave, liveErrors } = usePreferences()
  const [live, setLive] = useState<Problem[]>([])
  useEffect(() => onLiveProblems(setLive), [])
  // The compiler's word counts until a file is edited. After that, what is found while typing does.
  const problems = useMemo(() => {
    const built = result?.problems ?? []
    const files = new Set(built.map((problem) => problem.path))
    return liveErrors ? [...built, ...live.filter((problem) => !files.has(problem.path))] : built
  }, [live, liveErrors, result])
  const forgetBuilt = useCallback((path: string) => {
    if (!isPython(path) && (languageStatus().status !== 'ready' || !preferences().liveErrors)) return
    setResult((last) => last?.problems.some((problem) => problem.path === path)
      ? { ...last, problems: last.problems.filter((problem) => problem.path !== path) }
      : last)
  }, [])
  // Not after every key: marks move along with the text by themselves.
  const openFiles = paths.join('\n')
  useEffect(() => {
    for (const tab of tabs.current.values()) markProblems(tab.model, problems.filter((problem) => problem.path === tab.path))
  }, [openFiles, problems])

  const show = useCallback((path: string | null) => {
    const instance = code.current
    if (!instance) return
    const previous = current.current ? tabs.current.get(current.current) : undefined
    if (previous) previous.view = instance.saveViewState()
    const tab = path ? tabs.current.get(path) : undefined
    current.current = tab?.path ?? null
    instance.setModel(tab?.model ?? null)
    if (tab) {
      if (tab.view) instance.restoreViewState(tab.view)
      instance.focus()
    }
    setActive(tab?.path ?? null)
  }, [])

  const open = useCallback(
    async (path: string) => {
      if (!tabs.current.has(path)) {
        const onPi = fromPiTab(path)
        const text = await (onPi ? window.embed.readPiFile(onPi.id, onPi.path) : window.embed.readFile(path))
        // A second click may have opened it while the file was loading.
        if (!tabs.current.has(path)) {
          const model = createModel(path, text)
          const tab: Tab = { path, model, savedVersion: model.getAlternativeVersionId(), view: null }
          tabs.current.set(path, tab)
          model.onDidChangeContent(() => {
            forgetBuilt(tab.path)
            refresh()
          })
          refresh()
        }
      }
      show(path)
    },
    [refresh, show]
  )

  const save = useCallback(
    async (path: string) => {
      const tab = tabs.current.get(path)
      if (!tab || !isUnsaved(tab)) return
      const version = tab.model.getAlternativeVersionId()
      const onPi = fromPiTab(path)
      await (onPi ? window.embed.writePiFile(onPi.id, onPi.path, tab.model.getValue()) : window.embed.writeFile(path, tab.model.getValue()))
      tab.savedVersion = version
      refresh()
    },
    [refresh]
  )

  /** Open files of the sketch or project, without those on a Pi. */
  const ownTabs = (): string[] => [...tabs.current.keys()].filter((path) => !fromPiTab(path))

  /** Offers to save each unsaved file. Returns false if the person cancels. */
  const settle = useCallback(
    async (list: string[]): Promise<boolean> => {
      for (const path of list) {
        const tab = tabs.current.get(path)
        if (!tab || !isUnsaved(tab)) continue
        const choice = await window.embed.askUnsaved(tabName(path))
        if (choice === 'cancel') return false
        if (choice === 'save') await save(path)
      }
      return true
    },
    [save]
  )

  const drop = useCallback(
    (path: string) => {
      const order = [...tabs.current.keys()]
      const index = order.indexOf(path)
      if (current.current === path) show(order[index + 1] ?? order[index - 1] ?? null)
      tabs.current.get(path)?.model.dispose()
      tabs.current.delete(path)
      refresh()
    },
    [refresh, show]
  )

  const load = useCallback(
    async (next: Sketch) => {
      buildId.current++
      showResult(null)
      show(null)
      for (const tab of tabs.current.values()) tab.model.dispose()
      tabs.current.clear()
      refresh()
      setSketch(next)
      setPanel('sketch')
      setQuery('')
      setAdding(null)
      setNewName(null)
      setRenaming(null)
      if (next.files[0]) await open(next.files[0])
    },
    [open, refresh, show, showResult]
  )

  /** Runs one action at a time and shows any failure. */
  const run = useCallback(async (action: () => Promise<unknown>) => {
    if (busy.current) return
    busy.current = true
    setError(null)
    try {
      await action()
    } catch (problem) {
      setError(messageOf(problem))
    } finally {
      busy.current = false
    }
  }, [])

  // Saves every second while there is unsaved text. It waits for other actions, such as renaming a file.
  useEffect(() => {
    if (!autoSave || !unsaved.length) return
    const timer = setInterval(() => {
      if (busy.current) return
      busy.current = true
      const saveAll = async (): Promise<void> => { for (const path of [...tabs.current.keys()]) await save(path) }
      saveAll().catch((problem) => {
        clearInterval(timer)
        setError(messageOf(problem))
      }).finally(() => { busy.current = false })
    }, 1000)
    return () => clearInterval(timer)
  }, [autoSave, save, unsaved])

  /** Settles the sketch's files and gives the ones that were saved, or null if the person cancels. */
  const settleOwn = async (): Promise<string[] | null> => {
    const unsavedNow = (path: string): boolean => { const tab = tabs.current.get(path); return Boolean(tab && isUnsaved(tab)) }
    const before = ownTabs().filter(unsavedNow)
    return (await settle(before)) ? before.filter((path) => !unsavedNow(path)) : null
  }

  /** Shows what a pull changed on the disk. Files with unsaved text keep it. */
  const showPulled = async (next: Sketch): Promise<void> => {
    for (const path of ownTabs()) {
      const tab = tabs.current.get(path)
      if (!tab || isUnsaved(tab)) continue
      const text = next.files.includes(path) ? await window.embed.readFile(path) : await window.embed.readFile(path).catch(() => null)
      if (isUnsaved(tab) || tabs.current.get(path) !== tab) continue
      if (text === null) drop(path)
      else if (text !== tab.model.getValue()) {
        tab.model.setValue(text)
        tab.savedVersion = tab.model.getAlternativeVersionId()
      }
    }
    showFiles(next)
  }

  const switchSketch = useCallback(
    (pick: () => Promise<Sketch | null>) =>
      run(async () => {
        // Opening another sketch stops the build, which could leave the board half written.
        if (uploading.current) throw new Error('Wait for the upload to finish, or stop it first.')
        if (!(await settle([...tabs.current.keys()]))) return
        const next = await pick()
        if (next) await load(next)
      }),
    [load, run, settle]
  )

  const closeTab = useCallback(
    (path: string) =>
      run(async () => {
        if (await settle([path])) drop(path)
      }),
    [drop, run, settle]
  )

  /** Chooses the board that was found, or shows where to install it. */
  const useBoard = useCallback(async ({ name, board }: DetectedBoard) => {
    setError(null)
    if (!board) {
      openPanel('boards')
      setQuery(name.startsWith('ESP32') ? 'ESP32' : name.replace(/^(Raspberry Pi|Arduino) /, ''))
      setError(`Found ${name}. Install its board package here, then detect it again.`)
      return
    }
    try {
      await window.embed.chooseBoard(board)
      setBoards((now) => now && { ...now, board })
      setResult((last) => (last?.wrongBoard ? null : last))
      showSuccess(name === board.name ? `Found ${name}` : `Found ${name}. Using ${board.name}`)
    } catch (problem) {
      setError(messageOf(problem))
    }
  }, [openPanel, setError, showSuccess])
  const [detecting, setDetecting] = useState<string | null>(null)
  const detect = useCallback(async (device: Device) => {
    setError(null)
    choosePort(device.address)
    setDetecting(device.address)
    try {
      await useBoard(await window.embed.detectBoard(device.address))
    } catch (problem) {
      setError(messageOf(problem))
    } finally {
      setDetecting(null)
    }
  }, [choosePort, setError, useBoard])

  const python = sketch?.kind === 'python'
  const pythonOpen = useRef(python)
  pythonOpen.current = python
  /** Compiles the sketch, or checks a Python project. With a device, also sends it there. Flushing sends an empty sketch instead. */
  const build = useCallback(async (device: Device | null, flush = false) => {
    if (buildActive.current || busy.current || !tabs.current.size) return
    if (!pythonOpen.current && boards && !boards.board) {
      openPanel('boards')
      setError('Choose a board first.')
      return
    }
    // The compiler reads from disk, so save first.
    let saved = flush
    if (!flush) await run(async () => {
      for (const path of ownTabs()) await save(path)
      saved = true
    })
    if (!saved) return
    const id = ++buildId.current
    buildActive.current = true
    uploading.current = device !== null
    setStage(flush ? 'flushing' : 'verifying')
    // Messages about the last build would look like they are about this one.
    setToasts([])
    showResult(null)
    setOutput('Output')
    try {
      const next = await (!device ? window.embed.verify() : flush ? window.embed.flush(device.address) : window.embed.upload(device.address))
      if (id !== buildId.current) return
      showResult(next)
      if (next.problems.some((problem) => problem.severity === 'error')) setOutput('Problems')
      const { upload, wrongBoard } = next
      if (wrongBoard) {
        const { name, board } = wrongBoard
        setError(`Your board is ${name}, but ${boards?.board?.name ?? 'another board'} is chosen.`, {
          label: board ? `Use ${board.name}` : 'Find its package', run: () => void useBoard(wrongBoard)
        })
      } else if (upload?.status === 'ok') {
        showSuccess(flush ? 'Board cleared. Your code is unchanged.' : `Uploaded to ${device ? deviceName(device) : 'your board'}`)
        if (upload.port !== device?.address) choosePort(upload.port)
        // Opening the Serial Monitor also connects it.
        if (!flush && [...tabs.current.values()].some((tab) => /\bSerial\s*\.\s*begin\b/.test(tab.model.getValue()))) setOutput('Serial Monitor')
      } else if (upload?.status === 'failed') setError(upload.hint ?? `${flush ? 'The board could not be cleared' : 'The upload failed'}. See Output for details.`)
    } catch (problem) {
      if (id === buildId.current) setError(messageOf(problem))
    } finally {
      buildActive.current = false
      uploading.current = false
      setStage(null)
    }
  }, [boards, choosePort, openPanel, run, save, showResult, showSuccess, useBoard])
  /** Sends the Python project to the Pi and shows what it prints until it ends. */
  const runProgram = useCallback(async () => {
    if (buildActive.current || busy.current || !tabs.current.size) return
    if (!pi) {
      openPanel('devices')
      setError('Add your Raspberry Pi first.')
      return
    }
    let saved = false
    await run(async () => {
      for (const path of ownTabs()) await save(path)
      saved = true
    })
    if (!saved) return
    const id = ++buildId.current
    buildActive.current = true
    setStage('sending')
    setToasts([])
    setProgramText('')
    showResult(null)
    setOutput('Output')
    try {
      const next = await window.embed.runOnPi()
      if (id !== buildId.current) return
      showResult(next)
      const [problem] = next.problems
      // Found before sending: the code has mistakes.
      if (!next.program && next.status === 'failed') setOutput('Problems')
      else if (next.status === 'failed') setError(problem ? `${problem.message}${problem.hint ? `. ${problem.hint}` : ''}` : 'The program failed. See Output for details.')
    } catch (problem) {
      if (id === buildId.current) setError(messageOf(problem))
    } finally {
      buildActive.current = false
      setStage(null)
    }
  }, [openPanel, pi, run, save, showResult])
  const verify = useCallback(async () => build(null), [build])
  const askForDevice = useCallback(() => {
    openPanel('devices')
    setError(ports.devices.some((device) => device.usb && device.connected)
      ? 'Choose the device to use.'
      : 'Connect your board with a USB cable first.')
  }, [openPanel, ports])
  const upload = useCallback(async () => (python ? runProgram() : target ? build(target) : askForDevice()), [askForDevice, build, python, runProgram, target])

  useEffect(() => window.embed.onProgramStarted(() => setStage((now) => (now === 'sending' ? 'running' : now))), [])
  // As much as the main process keeps.
  useEffect(() => window.embed.onProgramText((text) => setProgramText((all) => (all + text).slice(-200_000))), [])
  useEffect(() => window.embed.onPis(setPis), [])
  useEffect(() => { void window.embed.pis().then(setPis, (problem) => setError(messageOf(problem))) }, [])
  // Follows new text, unless the person scrolled up to read.
  const outputBody = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  useEffect(() => {
    if (stage === 'sending') atEnd.current = true
    if (outputBody.current && atEnd.current) outputBody.current.scrollTop = outputBody.current.scrollHeight
  }, [programText, result, stage])

  useEffect(() => window.embed.onUploading(() => setStage((now) => (now === 'flushing' ? now : 'uploading'))), [])

  const serialText = useRef<(() => string) | null>(null)
  const memoryLine = result?.flash && result.ram ? `${memoryText('Flash', result.flash)} · ${memoryText('RAM', result.ram)}` : ''
  const buildText = result ? [result.upload?.hint, result.upload?.output, result.output].filter(Boolean).join('\n\n') : ''
  /** Copies everything in the open console tab, not only the part in view. */
  const copyConsole = (): void => {
    const text = {
      Output: () => [memoryLine, stage ? programText : buildText].filter(Boolean).join('\n'),
      Problems: () => problems
        .map(({ path, file, line, severity, message, hint }) => `${path ?? file}:${line}: ${severity}: ${message}${hint ? `\n  ${hint}` : ''}`)
        .join('\n'),
      'Serial Monitor': () => serialText.current?.() ?? '',
      Terminal: () => terminalText.current?.() ?? ''
    }[output]()
    if (!text) return setError('There is nothing to copy yet.')
    setError(null)
    void window.embed.copyText(text).then(() => showSuccess('Copied to the clipboard'), showError)
  }

  /** A file's text as it is now, whether or not it is open. */
  const readSource = useCallback(async (path: string) => tabs.current.get(path)?.model.getValue() ?? window.embed.readFile(path), [])

  const goTo = (problem: Pick<Problem, 'path' | 'line' | 'column'>): void => {
    const { path, line, column } = problem
    if (!path) return
    void run(async () => {
      await open(path)
      code.current?.setPosition({ lineNumber: line, column })
      code.current?.revealLineInCenterIfOutsideViewport(line)
      code.current?.focus()
    })
  }

  useEffect(() => {
    const instance = createEditor(host.current!)
    code.current = instance
    setCodeEditor(instance)
    void run(async () => {
      const existing = await window.embed.currentSketch()
      if (existing) await load(existing)
    })
    return () => instance.dispose()
  }, [load, run])

  useEffect(() => localStorage.setItem('console-side', consoleSide), [consoleSide])
  const moveConsole = useCallback(() => setConsoleSide((side) => (side === 'right' ? 'bottom' : 'right')), [])

  const focusSearch = useCallback(() => {
    // The box is hidden on some panels, so show it before moving focus there.
    flushSync(() => {
      setPaneHidden(false)
      setPanel((now) => (SEARCHES[now] ? now : 'sketch'))
    })
    search.current?.focus()
  }, [])

  useEffect(() => {
    const actions: Record<MenuCommand, () => void> = {
      'new-sketch': () => void switchSketch(() => window.embed.newSketch('arduino')),
      'new-python': () => void switchSketch(() => window.embed.newSketch('python')),
      'open-sketch': () => void switchSketch(window.embed.openSketch),
      save: () => {
        const path = current.current
        if (path) void run(() => save(path))
      },
      'close-tab': () => {
        if (settingsOpen) closeSettings()
        else if (current.current) void closeTab(current.current)
      },
      settings: openSettings,
      search: () => { if (!settingsOpen) focusSearch() },
      'move-console': moveConsole,
      'toggle-pane': togglePane,
      verify: () => void verify(),
      upload: () => void upload(),
      // Uploading always verifies first, so both start the same way.
      run: () => void upload(),
      serial: () => setOutput('Serial Monitor'),
      terminal: () => setOutput('Terminal'),
      'request-close': () =>
        void run(async () => {
          if (await settle([...tabs.current.keys()])) window.embed.closeWindow()
        })
    }
    return window.embed.onMenu((command) => actions[command]())
  }, [closeSettings, closeTab, focusSearch, moveConsole, openSettings, settingsOpen, togglePane, run, save, settle, switchSketch, upload, verify])

  const loadBoards = useCallback((): void => {
    setError(null)
    void window.embed.boards().then(setBoards, (problem) => setError(messageOf(problem), { label: 'Try again', run: loadBoards }))
  }, [setError])
  useEffect(loadBoards, [loadBoards])

  // Loaded on first use, because reading the catalog takes a moment.
  const wantsLibraries = panel === 'libraries' && !libraries
  useEffect(() => {
    if (wantsLibraries) void window.embed.libraries().then(setLibraries, (problem) => setError(messageOf(problem)))
  }, [wantsLibraries])

  useEffect(() => {
    const stop = window.embed.onDevices(setPorts)
    void window.embed.devices().then(setPorts)
    return stop
  }, [])

  const showError = (problem: unknown): void => setError(problem === null ? null : messageOf(problem))

  const addItem = (): void => {
    if (!adding) return
    const { folder, kind } = adding
    const name = adding.name.trim()
    if (!name) return setAdding(null)
    void run(async () => {
      setSketch(await window.embed[kind === 'folder' ? 'createFolder' : 'createFile'](folder, name))
      setAdding(null)
      if (kind !== 'folder') await open(folder ? `${folder}/${name}` : name)
    })
  }

  /** Shows the sketch after its files changed. */
  const showFiles = (next: Sketch): void => {
    // The last build may name files that have moved.
    showResult(null)
    refresh()
    setSketch(next)
  }
  /** Keeps a renamed file open, with its unsaved text. */
  const moveTab = (before: string, after: string): void => {
    tabs.current = new Map([...tabs.current.values()].map((tab) => {
      if (tab.path === before) {
        tab.path = after
        renameModel(tab.model, after)
      }
      return [tab.path, tab]
    }))
    if (current.current === before) {
      current.current = after
      setActive(after)
    }
  }
  const movePiTabs = (before: string, after: string): void => {
    for (const path of [...tabs.current.keys()]) {
      if (path === before || path.startsWith(`${before}/`)) moveTab(path, after + path.slice(before.length))
    }
    refresh()
  }
  const dropPiTabs = (gone: string): void => {
    for (const path of [...tabs.current.keys()]) if (path === gone || path.startsWith(`${gone}/`)) drop(path)
  }
  const renameSketch = (text: string | null): void => {
    const name = text?.trim()
    if (!sketch || !name || name === sketch.name) {
      setNewName(null)
      return setRenaming(null)
    }
    void run(async () => {
      const next = await window.embed.renameSketch(name)
      moveTab(`${sketch.name}.ino`, `${next.name}.ino`)
      showFiles(next)
      setNewName(null)
      setRenaming(null)
      showSuccess(`Renamed to ${next.name}`)
    })
  }
  const renameFile = (): void => {
    if (!renaming || !sketch) return
    const { path } = renaming
    const name = renaming.name.trim()
    if (!name || name === fileName(path)) return setRenaming(null)
    // The main file always has the sketch's name, so they change together.
    if (path === `${sketch.name}.ino`) return renameSketch(name.replace(/\.ino$/i, ''))
    void run(async () => {
      const after = path.slice(0, -fileName(path).length) + name
      // Code and plain text are edited differently, so that change opens the file again.
      const reopen = tabs.current.has(path) && languageOf(path) !== languageOf(after)
      if (reopen) await save(path)
      const next = await window.embed.renameFile(path, name)
      if (reopen) {
        const wasActive = current.current === path
        drop(path)
        if (wasActive) await open(after)
      } else moveTab(path, after)
      showFiles(next)
      setRenaming(null)
      showSuccess(`Renamed to ${name}`)
    })
  }
  const inFolder = (folder: string): string[] => [...tabs.current.keys()].filter((path) => path.startsWith(`${folder}/`))
  const renameFolder = (): void => {
    if (!renaming) return
    const { path } = renaming
    const name = renaming.name.trim()
    if (!name || name === fileName(path)) return setRenaming(null)
    void run(async () => {
      const after = path.slice(0, -fileName(path).length) + name
      const next = await window.embed.renameFolder(path, name)
      for (const file of inFolder(path)) moveTab(file, after + file.slice(path.length))
      showFiles(next)
      setRenaming(null)
      showSuccess(`Renamed to ${name}`)
    })
  }
  const rename = (): void => (renaming && sketch?.folders.includes(renaming.path) ? renameFolder() : renameFile())
  /** The menu for a folder, or for the whole sketch when the path is empty. */
  const openFolderMenu = async (path: string): Promise<void> => {
    setMenuFile(path)
    const action = await window.embed.folderMenu(path).catch(showError)
    setMenuFile(null)
    if (!action) return
    if (action === 'rename') return setRenaming({ path, name: fileName(path) })
    if (action !== 'delete') {
      // The name box is part of the list, which a search replaces.
      setQuery('')
      setExpanded(true)
      setRenaming(null)
      return setAdding({ folder: path, kind: action, name: '' })
    }
    void run(async () => {
      // The Trash gets the latest text, so nothing is lost.
      for (const file of inFolder(path)) await save(file)
      const next = await window.embed.deleteFolder(path)
      for (const file of inFolder(path)) drop(file)
      showFiles(next)
      showSuccess(`Moved ${fileName(path)} to the Trash`)
    })
  }
  const openFileMenu = async (path: string): Promise<void> => {
    setMenuFile(path)
    const action = await window.embed.fileMenu(path).catch(showError)
    setMenuFile(null)
    if (action === 'rename') setRenaming({ path, name: fileName(path) })
    if (action !== 'delete') return
    void run(async () => {
      // The Trash gets the latest text, so nothing is lost.
      if (tabs.current.has(path)) await save(path)
      const next = await window.embed.deleteFile(path)
      if (tabs.current.has(path)) drop(path)
      showFiles(next)
      showSuccess(`Moved ${fileName(path)} to the Trash`)
    })
  }

  const piList = (
    <Pis
      state={pis} python={python} onChange={setPis} onError={showError} onSuccess={showSuccess}
      onNewProject={() => void switchSketch(() => window.embed.newSketch('python'))}
      onConnected={() => openPanel('explorer')}
    />
  )
  const matches = sketch?.files.filter((path) => path.toLowerCase().includes(query.toLowerCase())) ?? []
  const connected = ports.devices.filter((device) => device.usb && device.connected).length
  const info = PANELS.find((item) => item.id === panel)!

  return (
    <>
    <div className="app" data-panel={panel} data-pane={paneHidden ? 'hidden' : 'shown'} inert={settingsOpen}>
      <header className="glass-top drag">
        <img src={appIcon} alt="" />
        <strong>Embed</strong>
        <button className="round" title="Search" aria-label="Search" onClick={focusSearch}>
          <Search size={16} />
        </button>
        <button className="round" title="Settings" aria-label="Settings" aria-haspopup="dialog" onClick={openSettings}>
          <Gear size={16} />
        </button>
      </header>

      <nav className="rail" aria-label="Panels">
        {paneHidden && (
          <button title="Show list" aria-label="Show list" onClick={togglePane}>
            <PanelLeftOpen size={20} strokeWidth={1.6} />
          </button>
        )}
        {PANELS.map(({ id, label, icon: Icon }) => (
          <button key={id} title={label} aria-label={label} aria-pressed={panel === id && !paneHidden} onClick={() => { openPanel(id); setQuery('') }}>
            <Icon size={20} strokeWidth={1.6} />
          </button>
        ))}
      </nav>

      <aside className="sidebar" hidden={paneHidden} aria-label={info.label}>
        {panel === 'sketch' && sketch && newName !== null ? (
          <input
            className="new-file rename"
            autoFocus
            value={newName}
            aria-label="Sketch name"
            onFocus={(event) => event.target.select()}
            onChange={(event) => setNewName(event.target.value)}
            onBlur={() => { if (newName.trim() === sketch.name || !newName.trim()) setNewName(null) }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') renameSketch(newName)
              if (event.key === 'Escape') setNewName(null)
            }}
          />
        ) : (
          <div className="title">
            <h1>{panel === 'sketch' ? (sketch?.name ?? 'Sketch') : info.label}</h1>
            {panel === 'sketch' && sketch && (
              <button className="icon" title="Rename sketch" aria-label="Rename sketch" onClick={() => setNewName(sketch.name)}>
                <Pencil size={14} />
              </button>
            )}
          </div>
        )}
        <label className="search" hidden={panel !== 'sketch' && !SEARCHES[panel]}>
          <Search size={15} aria-hidden />
          <input
            ref={search}
            value={query}
            placeholder={SEARCHES[panel] ?? 'Search'}
            aria-label={SEARCHES[panel] ?? 'Search files'}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setQuery('')
              if (event.key === 'Enter' && panel === 'sketch' && matches[0]) void run(() => open(matches[0]!))
            }}
          />
          <kbd>{window.embed.platform === 'darwin' ? '⌘K' : 'Ctrl K'}</kbd>
        </label>
        <div className="sidebar-body">
        {info.empty && <p className="empty">{info.empty}</p>}
        {/* Stays mounted so an install keeps its progress while another panel is open. */}
        <div hidden={panel !== 'boards'}>
          <Boards detecting={detecting !== null} onDetect={() => void (target ? detect(target) : askForDevice())} state={boards} query={panel === 'boards' ? query : ''} onChange={setBoards} onError={showError} onSuccess={showSuccess} />
        </div>
        {/* Stays mounted so a push goes on, and a message being typed is kept. */}
        {sketch && (
          <Git
            key={sketch.root} visible={panel === 'git'} changes={`${unsaved.join('\n')}\0${sketch.files.join('\n')}`} active={active}
            onSettle={settleOwn} onOpen={(path) => void run(() => open(path))} onPulled={showPulled}
            onChange={() => setGitChange((count) => count + 1)} onError={showError} onSuccess={showSuccess}
          />
        )}
        {panel === 'git' && !sketch && <p className="empty">Open or create a sketch to use Git with it.</p>}
        <div hidden={panel !== 'libraries'}>
          <Libraries
            visible={panel === 'libraries'}
            state={libraries}
            query={panel === 'libraries' ? query : ''}
            onChange={setLibraries}
            onError={showError} onSuccess={showSuccess}
            onInclude={active && isSource(active) ? (headers) => addIncludes(tabs.current.get(active)!.model, headers) : null}
          />
        </div>
        {panel === 'pins' && sketch && !python && !boards && <p className="empty loading">Loading boards <LoaderCircle className="spin" size={14} aria-hidden /></p>}
        {panel === 'pins' && sketch && (python || boards) && <Visualization python={python} board={python ? { ...PI_BOARD, name: pi?.name ?? PI_BOARD.name } : boards!.board} files={sketch.files} code={codeEditor} read={readSource} onOpen={goTo} />}
        {panel === 'pins' && !sketch && <p className="empty">Open or create a sketch to see which pins it uses.</p>}
        {panel === 'explorer' && (pi ? (
          <PiFiles
            key={pi.id} pi={pi} online={piOnline} active={active} onError={showError} onSuccess={showSuccess}
            onOpen={(tab) => void run(() => open(tab))} onMoved={movePiTabs} onDeleted={dropPiTabs}
          />
        ) : (
          <div className="pis">
            <p className="empty">Connect a Raspberry Pi to see its files here.</p>
            <button className="small add" onClick={() => openPanel('devices')}>Open Devices</button>
          </div>
        ))}
        {panel === 'devices' && python && piList}
        {panel === 'devices' && <Devices state={ports} selected={target?.address ?? null} onChoose={choosePort} detecting={detecting} onDetect={(device) => void detect(device)} />}
        {panel === 'devices' && !python && piList}
        {panel === 'sketch' && !sketch && <p className="empty">Open or create a sketch to see its files.</p>}
        {panel === 'sketch' && sketch && (
          <>
            <div className="section">
              <button className="section-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                <ChevronDown size={15} aria-hidden /> Files
              </button>
              <button className="icon" title="New file or folder" aria-label="New file or folder" onClick={() => void openFolderMenu('')}>
                <Plus size={16} />
              </button>
            </div>
            {expanded && (
              <Files
                key={sketch.root}
                sketch={sketch} query={query} matches={matches} active={active} menu={menuFile}
                adding={adding} renaming={renaming} onAdding={setAdding} onRenaming={setRenaming}
                onAdd={addItem} onRename={rename}
                onOpen={(path) => void run(() => open(path))}
                onFileMenu={(path) => void openFileMenu(path)}
                onFolderMenu={(path) => void openFolderMenu(path)}
              />
            )}
          </>
        )}
        </div>
      </aside>
      {!paneHidden && <PaneResizer kind={panel === 'pins' ? 'pins' : 'list'} />}

      <main>
        <div className="toolbar drag">
          {!paneHidden && (
            <button className="icon" title="Hide list" aria-label="Hide list" onClick={togglePane}>
              <PanelLeftClose size={18} />
            </button>
          )}
          {!python && (
            <button className="pill" title="Choose a board" onClick={() => { openPanel('boards'); setQuery('') }}>
              <Cpu size={16} aria-hidden /> <span>{boards ? (boards.board?.name ?? 'Choose a board') : 'Loading boards'}</span>
              {!boards && <LoaderCircle className="spin" size={14} aria-hidden />}
            </button>
          )}
          {/* A connected Pi says enough when no board is plugged in. */}
          {!python && (target || connected > 0 || !piOnline) && (
            <button className="pill" title={target ? `Uploads go to ${target.name}${target.drive ? '' : ` on ${target.address}`}` : 'Show devices'} onClick={() => openPanel('devices')}>
              <i className="light" data-on={connected > 0 || target !== null} aria-hidden />
              <span>{target ? (target.drive ? 'Pico' : shortPort(target.address)) : connected === 0 ? 'No device connected' : connected === 1 ? '1 device connected' : `${connected} devices connected`}</span>
              {(target ? target.usb : connected > 0) && <Usb size={16} aria-hidden />}
            </button>
          )}
          {(python || piOnline) && (
            <button className="pill" title={pi ? `Python projects run on ${pi.user}@${pi.host}` : 'Add a Raspberry Pi'} onClick={() => openPanel('devices')}>
              {pi ? <PiLight online={piOnline} /> : <Server size={16} aria-hidden />}
              <span>{pi?.name ?? 'Add a Raspberry Pi'}</span>
              {pi && <Wifi size={16} aria-hidden />}
            </button>
          )}
          <div className="actions">
            {stage && (
              <span className="action step">
                <LoaderCircle className="spin" size={16} aria-hidden /> {STAGES[stage]}
              </span>
            )}
            {sketch && !python && !stage && (
              <button className="action" title="Clear the program and saved data from the board. Your code stays." onClick={() => void (target ? build(target, true) : askForDevice())}>
                <Eraser size={15} aria-hidden /> Flush
              </button>
            )}
            {sketch && (
              // One button that changes, so it keeps the keyboard focus.
              <button
                className={stage ? 'action main' : 'action main primary'}
                title={stage ? 'Stop' : python ? 'Run on the Raspberry Pi' : 'Verify, then upload to the board'}
                onClick={(event) => {
                  if (!stage) void upload()
                  // The second click of a double-click on Run must not stop it.
                  else if (event.detail < 2) window.embed.stopBuild()
                }}
              >
                {stage ? <><Square size={14} aria-hidden /> Stop</> : <><Play size={15} aria-hidden /> Run</>}
              </button>
            )}
          </div>
        </div>
        <div className="work" data-console={consoleSide}>
        <div className="code">
        <div className="tabs">
          {paths.map((path) => (
            <div key={path} className="tab" data-active={path === active}>
              <button aria-current={path === active} title={tabName(path)} onClick={() => show(path)}>
                {fromPiTab(path) ? <Server size={14} aria-hidden /> : <File size={14} aria-hidden />} {fromPiTab(path)?.path ?? path}
                {unsaved.includes(path) && <i className="dot" role="img" aria-label="Unsaved changes" />}
              </button>
              <button className="icon" aria-label={`Close ${tabName(path)}`} onClick={() => void closeTab(path)}>
                <X size={14} />
              </button>
            </div>
          ))}
        </div>
        <div className="editor-area">
          <div className="editor" ref={host} hidden={!active} />
          {!active && (
            <div className="welcome">
              <h2>{sketch ? 'No file open' : 'Start with a sketch'}</h2>
              <p>{sketch ? 'Choose a file from the sidebar.' : 'Create an Arduino sketch, or a Python project for a Raspberry Pi.'}</p>
              {!sketch && (
                <div>
                  <button className="primary" onClick={() => void switchSketch(window.embed.openSketch)}><FolderOpen size={16} aria-hidden /> Open sketch</button>
                  <button onClick={() => void switchSketch(() => window.embed.newSketch('arduino'))}><Plus size={16} aria-hidden /> New sketch</button>
                  <button onClick={() => void switchSketch(() => window.embed.newSketch('python'))}><Plus size={16} aria-hidden /> New Python project</button>
                </div>
              )}
            </div>
          )}
        </div>
        </div>
        <Resizer side={consoleSide} />
        <section className="output" aria-label="Console">
          <div className="output-tabs">
            {OUTPUT_TABS.map((name) => (
              <button key={name} aria-label={name === 'Serial Monitor' ? name : undefined} aria-pressed={name === output} onClick={() => setOutput(name)}>
                {/* The full name doesn't fit when the console is narrow. */}
                {name === 'Serial Monitor' ? 'Serial' : name}
                {name === 'Problems' && problems.length > 0 && <span className="count">{problems.length}</span>}
              </button>
            ))}
            <span className="status" role="status" data-status={stage ?? result?.upload?.status ?? result?.status}>
              {stage ? STAGES[stage] : result && statusText(result)}
            </span>
            {output === 'Terminal' && (
              <button className="icon renew" title="New terminal in the sketch's folder" aria-label="New terminal" onClick={() => restartTerminal.current?.()}>
                <RotateCcw size={15} />
              </button>
            )}
            <button className="icon copy" title={`Copy all of ${output}`} aria-label="Copy console" onClick={copyConsole}>
              <Copy size={15} />
            </button>
            <button
              className="icon move"
              title={consoleSide === 'right' ? 'Move console to the bottom' : 'Move console to the right'}
              aria-label={consoleSide === 'right' ? 'Move console to the bottom' : 'Move console to the right'}
              onClick={moveConsole}
            >
              {consoleSide === 'right' ? <PanelBottom size={16} /> : <PanelRight size={16} />}
            </button>
          </div>
          {output === 'Serial Monitor' && <SerialMonitor target={target?.drive ? null : target} logText={serialText} onNeedDevice={target?.drive ? () => setError('Upload a sketch to the Pico first. Then it can send messages.') : askForDevice} onError={showError} onSuccess={showSuccess} />}
          {terminalUsed && <Terminal hidden={output !== 'Terminal'} text={terminalText} restart={restartTerminal} onError={showError} />}
          <div className="output-body" ref={outputBody} onScroll={({ currentTarget: box }) => { atEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < 24 }} hidden={output === 'Serial Monitor' || output === 'Terminal'}>
            {output === 'Output' && memoryLine && <p>{memoryLine}</p>}
            {output === 'Output' && (
              <pre>
                {stage === 'sending' ? `Sending ${sketch?.name} to ${pi?.name ?? 'your Raspberry Pi'}…`
                  : stage === 'running' ? programText || 'Running. Nothing printed yet.'
                  : stage === 'uploading' ? `Uploading ${sketch?.name} to ${target ? deviceName(target) : 'your board'}. Keep it connected…`
                  : stage === 'flushing' ? `Clearing ${target ? deviceName(target) : 'your board'}. Keep it connected…`
                  : stage ? `Verifying ${sketch?.name} for ${boards?.board?.name ?? 'your board'}…`
                  : result ? buildText || (result.program ? 'The program printed nothing.' : '')
                  : python ? 'What your program prints will appear here.' : 'Build output will appear here.'}
              </pre>
            )}
            {output === 'Problems' && !problems.length && (
              <p>{result?.status === 'failed' && !result.program ? 'The build failed. See Output for details.' : 'No problems.'}</p>
            )}
            {output === 'Problems' && problems.map((problem, index) => (
              <div key={index} className="problem-row">
              <button className="problem" disabled={!problem.path} onClick={() => goTo(problem)}>
                {problem.severity === 'error' ? <CircleAlert size={15} aria-label="Error" /> : <TriangleAlert size={15} aria-label="Warning" />}
                <span>{problem.message}{problem.hint && <small>{problem.hint}</small>}</span>
                <span className="place">{problem.path ?? problem.file}:{problem.line}</span>
              </button>
              {problem.missingHeader && (
                <button className="small" onClick={() => {
                  openPanel('libraries')
                  setQuery(problem.missingHeader!.split('/').pop()!.replace(/\.\w+$/, ''))
                }}>
                  Find library
                </button>
              )}
              </div>
            ))}
          </div>
        </section>
        </div>
        <StatusBar code={codeEditor} sketch={sketch?.root ?? null} gitChange={gitChange} />
      </main>
    </div>
    {settingsOpen && <Settings onClose={closeSettings} onError={showError} onSuccess={showSuccess} />}
    <Toasts items={toasts} onDismiss={dismissToast} />
    </>
  )
}
