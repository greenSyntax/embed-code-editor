import { editor, languages, MarkerSeverity, Range } from 'monaco-editor/editor.js'
import 'monaco-editor/features/register.all.js'
import { conf, language } from 'monaco-editor/languages/definitions/cpp/cpp.js'
import { conf as pythonConf, language as python } from 'monaco-editor/languages/definitions/python/python.js'
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker'
import type { Problem } from '../../shared/api'
import { fromPiTab } from '../../shared/pi'
import { followModel } from './language'
import { fileTypeOf } from './fileTypes'
import { onPreferences, preferences } from './preferences'
import { syntax } from './syntax'

self.MonacoEnvironment = { getWorker: () => new EditorWorker() }

const ARDUINO_CONSTANTS = [
  'HIGH', 'LOW', 'INPUT', 'OUTPUT', 'INPUT_PULLUP', 'INPUT_PULLDOWN', 'LED_BUILTIN',
  'CHANGE', 'RISING', 'FALLING', 'MSBFIRST', 'LSBFIRST', 'PI', 'DEC', 'HEX', 'OCT', 'BIN',
  'true', 'false', 'nullptr', 'NULL'
]
const ARDUINO_TYPES = [
  'String', 'byte', 'word', 'boolean', 'size_t',
  'int8_t', 'int16_t', 'int32_t', 'int64_t', 'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t'
]

languages.register({ id: 'arduino', extensions: ['.ino', '.pde', '.cpp', '.h', '.c'] })
languages.setLanguageConfiguration('arduino', conf)
languages.setMonarchTokensProvider('arduino', {
  ...language,
  arduinoConstants: ARDUINO_CONSTANTS,
  arduinoTypes: ARDUINO_TYPES,
  tokenizer: {
    ...language.tokenizer,
    root: [
      // A name followed by "(" is a call or a definition, unless it is a keyword such as "if".
      [
        /[a-zA-Z_]\w*(?=\s*\()/,
        {
          cases: {
            '@arduinoTypes': 'type',
            '@keywords': { token: 'keyword.$0' },
            '@default': 'function'
          }
        }
      ],
      // Everything else falls through to the C++ rules.
      [
        /[a-zA-Z_]\w*(?!["\w])/,
        {
          cases: {
            '@arduinoConstants': 'constant',
            '@arduinoTypes': 'type',
            '@keywords': { token: 'keyword.$0' },
            '@default': 'identifier'
          }
        }
      ],
      ...language.tokenizer.root
    ]
  }
})

/** Only the real keywords. Monaco's list also has functions, such as print. */
const PYTHON_KEYWORDS = [
  'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif', 'else', 'except',
  'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass',
  'raise', 'return', 'try', 'while', 'with', 'yield'
]
languages.register({ id: 'python', extensions: ['.py'] })
languages.setLanguageConfiguration('python', pythonConf)
languages.setMonarchTokensProvider('python', {
  ...python,
  pythonKeywords: PYTHON_KEYWORDS,
  pythonConstants: ['True', 'False', 'None'],
  tokenizer: {
    ...python.tokenizer,
    root: [
      [/[a-zA-Z_]\w*(?=\s*\()/, { cases: { '@pythonKeywords': 'keyword', '@default': 'function' } }],
      // Not the letter before a text, as in f"…".
      [/[a-zA-Z_]\w*(?!["'\w])/, { cases: { '@pythonConstants': 'constant', '@pythonKeywords': 'keyword', '@default': 'identifier' } }],
      ...python.tokenizer.root
    ]
  }
})

const color = (hex: string): string => hex.slice(1)

/** The editor's own parts that aren't code. */
const parts = {
  dark: { strong: '#ffffff', raised: '#1a1a1a', border: '#333333', focus: '#6a74ff', selection: '#424ef166' },
  light: { strong: '#1b1c1f', raised: '#f5f5f8', border: '#d9d9df', focus: '#4a55f0', selection: '#424ef133' }
}
for (const theme of ['dark', 'light'] as const) {
  const colors = syntax[theme]
  const { strong, raised, border, focus, selection } = parts[theme]
  editor.defineTheme(`embed-${theme}`, {
    base: theme === 'dark' ? 'vs-dark' : 'vs',
    inherit: true,
    rules: [
      { token: '', foreground: color(colors.text) },
      { token: 'identifier', foreground: color(colors.text) },
      { token: 'delimiter', foreground: color(colors.text) },
      { token: 'keyword', foreground: color(colors.keyword) },
      { token: 'function', foreground: color(colors.function) },
      { token: 'string', foreground: color(colors.string) },
      { token: 'number', foreground: color(colors.number) },
      { token: 'constant', foreground: color(colors.constant) },
      { token: 'type', foreground: color(colors.type) },
      { token: 'comment', foreground: color(colors.comment) },
      // Names in settings, web and shell files. Monaco's own theme has a color for each of these.
      ...['key', 'attribute.name', 'variable', 'variable.predefined'].map((token) => ({ token, foreground: color(colors.function) })),
      ...['tag', 'metatag'].map((token) => ({ token, foreground: color(colors.keyword) })),
      ...['attribute.value', 'string.escape'].map((token) => ({ token, foreground: color(colors.string) })),
      ...['number.hex', 'attribute.value.number', 'attribute.value.unit', 'attribute.value.hex'].map((token) => ({ token, foreground: color(colors.number) }))
    ],
    colors: {
      'editor.background': colors.background,
      'editor.foreground': colors.text,
      'editorLineNumber.foreground': colors.lineNumber,
      'editorLineNumber.activeForeground': strong,
      'editor.lineHighlightBackground': raised,
      'editor.lineHighlightBorder': '#00000000',
      'editor.selectionBackground': selection,
      'editorCursor.foreground': strong,
      'editorWidget.background': raised,
      'editorWidget.border': border,
      focusBorder: focus,
      // One color at every nesting level, as in the design. Monaco can reset the option that turns these colors off.
      ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((level) => [`editorBracketHighlight.foreground${level}`, colors.text]))
    }
  })
}
/** The main process turns the Theme setting into the page's light or dark mode, and also follows the system. */
const lightMode = window.matchMedia('(prefers-color-scheme: light)')
const themeName = (): string => (lightMode.matches ? 'embed-light' : 'embed-dark')
lightMode.addEventListener('change', () => editor.setTheme(themeName()))

const SOURCE = /\.(ino|pde|h|hh|hpp|c|cc|cpp|cxx)$/i

export const isSource = (path: string): boolean => SOURCE.test(path)
export const isPython = (path: string): boolean => /\.py$/i.test(path)
export const languageOf = (path: string, text?: string): string => (isSource(path) ? 'arduino' : isPython(path) ? 'python' : fileTypeOf(path, text))

export function createModel(path: string, text: string): editor.ITextModel {
  const model = editor.createModel(text, languageOf(path, text))
  // The language server reads only the sketch or project on this computer.
  if (fromPiTab(path) || (!isSource(path) && !isPython(path))) return model
  followModel(model, path)
  return model
}

/** Adds #include lines at the top of a file, skipping headers it already includes. Can be undone. */
export function addIncludes(model: editor.ITextModel, headers: string[]): void {
  const present = new Set([...model.getValue().matchAll(/^\s*#\s*include\s*[<"]([^>"]+)[>"]/gm)].map((match) => match[1]))
  const lines = headers.filter((header) => !present.has(header)).map((header) => `#include <${header}>\n`)
  if (!lines.length) return
  model.pushStackElement()
  model.pushEditOperations([], [{ range: new Range(1, 1, 1, 1), text: lines.join('') }], () => null)
  model.pushStackElement()
}

/** Underlines a file's problems in the editor. */
export const markProblems = (model: editor.ITextModel, problems: Problem[]): void =>
  editor.setModelMarkers(
    model,
    'build',
    problems.map((problem) => {
      const position = model.validatePosition({ lineNumber: problem.line, column: problem.column })
      const word = model.getWordAtPosition(position)
      return {
        severity: problem.severity === 'error' ? MarkerSeverity.Error : MarkerSeverity.Warning,
        message: problem.hint ? `${problem.message}\n${problem.hint}` : problem.message,
        startLineNumber: position.lineNumber,
        startColumn: problem.endColumn ? position.column : (word?.startColumn ?? position.column),
        endLineNumber: position.lineNumber,
        endColumn: problem.endColumn ?? word?.endColumn ?? position.column + 1
      }
    })
  )

/** The parts of the editor that can be changed in Settings. */
function chosenOptions(): editor.IEditorOptions & editor.IGlobalEditorOptions {
  const { fontSize, tabSize, wordWrap, suggestions } = preferences()
  return {
    fontSize,
    lineHeight: Math.round(fontSize * 1.86),
    tabSize,
    wordWrap: wordWrap ? 'on' : 'off',
    // With these off, Control+Space still shows suggestions.
    quickSuggestions: suggestions ? { other: true, comments: false, strings: false } : false,
    suggestOnTriggerCharacters: suggestions,
    parameterHints: { enabled: suggestions }
  }
}

export const createEditor = (element: HTMLElement): editor.IStandaloneCodeEditor => {
  const instance = editor.create(element, {
    model: null,
    theme: themeName(),
    fontFamily: "'Fira Code', monospace",
    fontLigatures: true,
    ...chosenOptions(),
    automaticLayout: true,
    minimap: { enabled: false },
    overviewRulerBorder: false,
    scrollBeyondLastLine: false,
    padding: { top: 14, bottom: 14 },
    ariaLabel: 'Code editor',
    // Lets suggestions and hints reach past the edge of the code area.
    fixedOverflowWidgets: true
  })
  // Monaco measures characters once, so measure again when the font is ready.
  const stop = onPreferences(() => instance.updateOptions(chosenOptions()))
  instance.onDidDispose(stop)
  void document.fonts.load("14px 'Fira Code'").then(() => editor.remeasureFonts())
  return instance
}

export type { editor }
