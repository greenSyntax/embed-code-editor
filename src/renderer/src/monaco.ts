import { editor, languages, MarkerSeverity, Range } from 'monaco-editor/editor.js'
import 'monaco-editor/features/register.all.js'
import { conf, language } from 'monaco-editor/languages/definitions/cpp/cpp.js'
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker'
import type { Problem } from '../../shared/api'
import { followModel } from './language'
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

const color = (hex: string): string => hex.slice(1)

editor.defineTheme('embed-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: '', foreground: color(syntax.text) },
    { token: 'identifier', foreground: color(syntax.text) },
    { token: 'delimiter', foreground: color(syntax.text) },
    { token: 'keyword', foreground: color(syntax.keyword) },
    { token: 'function', foreground: color(syntax.function) },
    { token: 'string', foreground: color(syntax.string) },
    { token: 'number', foreground: color(syntax.number) },
    { token: 'constant', foreground: color(syntax.constant) },
    { token: 'type', foreground: color(syntax.type) },
    { token: 'comment', foreground: color(syntax.comment) }
  ],
  colors: {
    'editor.background': syntax.background,
    'editor.foreground': syntax.text,
    'editorLineNumber.foreground': syntax.lineNumber,
    'editorLineNumber.activeForeground': '#ffffff',
    'editor.lineHighlightBackground': '#1a1a1a',
    'editor.lineHighlightBorder': '#00000000',
    'editor.selectionBackground': '#424ef166',
    'editorCursor.foreground': '#ffffff',
    'editorWidget.background': '#1a1a1a',
    'editorWidget.border': '#333333',
    focusBorder: '#6a74ff',
    // White at every nesting level, as in the design. Monaco can reset the option that turns these colors off.
    ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((level) => [`editorBracketHighlight.foreground${level}`, syntax.text]))
  }
})

const SOURCE = /\.(ino|pde|h|hh|hpp|c|cc|cpp|cxx)$/i

export const isSource = (path: string): boolean => SOURCE.test(path)

export function createModel(path: string, text: string): editor.ITextModel {
  if (!isSource(path)) return editor.createModel(text, 'plaintext')
  const model = editor.createModel(text, 'arduino')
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
    theme: 'embed-dark',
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
