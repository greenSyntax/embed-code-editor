// Must come first. Registering a language starts Monaco, and features added after that don't work.
import 'monaco-editor/features/register.all.js'
import { editor, languages, type IRange } from 'monaco-editor/editor.js'
import type { LanguageState, Problem } from '../../shared/api'
import { placeSemicolon } from '../../shared/semicolon'

// Connects the editor to the language server that runs in the main process.
// Lines and columns start at 0 there and at 1 here.

interface ServerRange {
  start: { line: number; character: number }
  end: { line: number; character: number }
}
type ServerText = string | { value: string }
interface ServerSuggestion {
  label: string
  kind?: number
  detail?: string
  documentation?: ServerText
  sortText?: string
  filterText?: string
  insertText?: string
  insertTextFormat?: number
  textEdit?: { range: ServerRange; newText: string }
}
interface ServerSignatures {
  signatures: { label: string; documentation?: ServerText; parameters?: { label: string | [number, number]; documentation?: ServerText }[] }[]
  activeSignature?: number
  activeParameter?: number
}
interface ServerHover {
  contents: ServerText
  range?: ServerRange
}

const PLAIN_WORD = 1
const SNIPPET = 2
const { CompletionItemKind: Kind } = languages
// In the order the protocol numbers them, starting at 1.
const KINDS = [
  Kind.Text, Kind.Method, Kind.Function, Kind.Constructor, Kind.Field, Kind.Variable, Kind.Class, Kind.Interface,
  Kind.Module, Kind.Property, Kind.Unit, Kind.Value, Kind.Enum, Kind.Keyword, Kind.Snippet, Kind.Color, Kind.File,
  Kind.Reference, Kind.Folder, Kind.EnumMember, Kind.Constant, Kind.Struct, Kind.Event, Kind.Operator, Kind.TypeParameter
]

const models = new Map<editor.ITextModel, string>()
const listeners = new Set<(state: LanguageState) => void>()
let state: LanguageState = { status: 'off', reason: null }

// Errors found while typing, by file.
const live = new Map<string, Problem[]>()
const liveTimers = new Map<string, ReturnType<typeof setTimeout>>()
const liveListeners = new Set<(problems: Problem[]) => void>()
/** Half-typed code is always wrong, so errors wait for a short pause. */
const PAUSE = 500

const toRange = ({ start, end }: ServerRange): IRange => ({
  startLineNumber: start.line + 1,
  startColumn: start.character + 1,
  endLineNumber: end.line + 1,
  endColumn: end.character + 1
})
const toMarkdown = (text: ServerText | undefined): { value: string } | undefined =>
  text ? { value: typeof text === 'string' ? text : text.value } : undefined

const announce = (model: editor.ITextModel, path: string): void => window.embed.openInLanguage(path, model.getValue())

function setState(next: LanguageState): void {
  state = next
  if (next.status === 'off') for (const path of [...live.keys()]) setLive(path, [])
  // A new server knows nothing yet, so it needs every open file.
  if (next.status === 'ready') for (const [model, path] of models) announce(model, path)
  listeners.forEach((listener) => listener(next))
}

function setLive(path: string, problems: Problem[]): void {
  clearTimeout(liveTimers.get(path))
  liveTimers.delete(path)
  if (!problems.length && !live.has(path)) return
  if (problems.length) live.set(path, problems)
  else live.delete(path)
  const all = [...live.values()].flat()
  liveListeners.forEach((listener) => listener(all))
}
/** Tells when the errors found while typing change. */
export function onLiveProblems(listener: (problems: Problem[]) => void): () => void {
  liveListeners.add(listener)
  return () => liveListeners.delete(listener)
}

const typedAt = new Map<string, number>()
window.embed.onLanguageProblems((path, problems) => {
  // Fixed errors go away at once.
  if (!problems.length) return setLive(path, [])
  const show = (): void => {
    const wait = (typedAt.get(path) ?? 0) + PAUSE - Date.now()
    if (wait > 0) return void liveTimers.set(path, setTimeout(show, wait))
    const model = [...models].find(([, name]) => name === path)?.[0]
    if (model) setLive(path, problems.map((problem) => placeSemicolon(problem, model.getValue())))
  }
  clearTimeout(liveTimers.get(path))
  show()
})
window.embed.onLanguageState(setState)
void window.embed.languageState().then((next) => {
  if (state.status === 'off') setState(next)
})

export const languageStatus = (): LanguageState => state
export function onLanguageStatus(listener: (state: LanguageState) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Keeps the server's copy of a file the same as the editor's. */
export function followModel(model: editor.ITextModel, path: string): void {
  models.set(model, path)
  if (state.status === 'ready') announce(model, path)
  model.onDidChangeContent(({ changes }) => {
    if (!changes.length) return
    typedAt.set(models.get(model)!, Date.now())
    // Every range refers to the text before the change, so apply the last one first.
    const edits = [...changes].sort((a, b) => b.rangeOffset - a.rangeOffset).map(({ range, text }) => ({
      range: {
        start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
        end: { line: range.endLineNumber - 1, character: range.endColumn - 1 }
      },
      text
    }))
    window.embed.changeInLanguage(models.get(model)!, edits)
  })
  model.onWillDispose(() => {
    window.embed.closeInLanguage(models.get(model)!)
    setLive(models.get(model)!, [])
    models.delete(model)
  })
}

/** Use when an open file is renamed. The language server restarts then, and gets the file again. */
export function renameModel(model: editor.ITextModel, path: string): void {
  if (models.has(model)) models.set(model, path)
}

async function ask<T>(
  question: 'completion' | 'signature' | 'hover',
  model: editor.ITextModel,
  position: { lineNumber: number; column: number },
  trigger?: string
): Promise<T | null> {
  const path = models.get(model)
  if (!path || state.status !== 'ready') return null
  return (await window.embed.askLanguage(question, path, position.lineNumber - 1, position.column - 1, trigger)) as T | null
}

const completions: Omit<languages.CompletionItemProvider, 'triggerCharacters'> = {
  async provideCompletionItems(model, position, context) {
    const answer = await ask<{ isIncomplete?: boolean; items?: ServerSuggestion[] }>(
      'completion', model, position, context.triggerCharacter
    )
    const word = model.getWordUntilPosition(position)
    const here = {
      startLineNumber: position.lineNumber,
      startColumn: word.startColumn,
      endLineNumber: position.lineNumber,
      endColumn: position.column
    }
    // Before it has read the board's files, the server only offers words from the sketch. Monaco does that itself.
    const useful = (answer?.items ?? []).filter((item) => item.kind !== PLAIN_WORD || item.label.startsWith('•'))
    return {
      incomplete: answer?.isIncomplete,
      suggestions: useful.map((item) => {
        // Labels start with a space, or a dot when the server would add an #include.
        const label = item.label.replace(/^[ •]/, '')
        const name = item.filterText && label.startsWith(item.filterText) ? item.filterText : label
        return {
          label: { label: name, detail: label.slice(name.length), description: item.detail },
          kind: KINDS[(item.kind ?? 1) - 1] ?? Kind.Text,
          insertText: item.textEdit?.newText ?? item.insertText ?? name,
          insertTextRules:
            item.insertTextFormat === SNIPPET ? languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
          range: item.textEdit ? toRange(item.textEdit.range) : here,
          documentation: toMarkdown(item.documentation),
          sortText: item.sortText,
          filterText: item.filterText
        }
      })
    }
  }
}
languages.registerCompletionItemProvider('arduino', { ...completions, triggerCharacters: ['.', '>', ':', '<', '"', '/'] })
languages.registerCompletionItemProvider('python', { ...completions, triggerCharacters: ['.', '[', '"', "'"] })

languages.registerSignatureHelpProvider(['arduino', 'python'], {
  signatureHelpTriggerCharacters: ['(', ','],
  async provideSignatureHelp(model, position) {
    const answer = await ask<ServerSignatures>('signature', model, position)
    if (!answer?.signatures?.length) return null
    return {
      value: {
        activeSignature: answer.activeSignature ?? 0,
        activeParameter: answer.activeParameter ?? 0,
        signatures: answer.signatures.map((item) => ({
          label: item.label,
          documentation: toMarkdown(item.documentation),
          parameters: (item.parameters ?? []).map((parameter) => ({
            label: parameter.label,
            documentation: toMarkdown(parameter.documentation)
          }))
        }))
      },
      dispose: () => {}
    }
  }
})

languages.registerHoverProvider(['arduino', 'python'], {
  async provideHover(model, position) {
    const answer = await ask<ServerHover>('hover', model, position)
    const text = toMarkdown(answer?.contents)
    if (!text?.value) return null
    return { contents: [text], range: answer?.range && toRange(answer.range) }
  }
})
