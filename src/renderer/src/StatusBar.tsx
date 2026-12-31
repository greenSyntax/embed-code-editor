import { useEffect, useState, useSyncExternalStore } from 'react'
import { GitBranch } from 'lucide-react'
import { languageStatus, onLanguageStatus } from './language'
import type { editor } from './monaco'

interface Details {
  eol: string
  position: string
  indent: string
}

function detailsOf(code: editor.IStandaloneCodeEditor): Details | null {
  const model = code.getModel()
  const at = code.getPosition()
  if (!model || !at) return null
  const { insertSpaces, indentSize, tabSize } = model.getOptions()
  return {
    eol: model.getEOL() === '\r\n' ? 'CRLF' : 'LF',
    position: `Line ${at.lineNumber}:${at.column}`,
    indent: insertSpaces ? `${indentSize} spaces` : `Tabs: ${tabSize}`
  }
}

/** Facts about the open file and the sketch's Git branch. */
export function StatusBar({ code, sketch, gitChange }: { code: editor.IStandaloneCodeEditor | null; sketch: string | null; gitChange: number }): React.JSX.Element {
  const [details, setDetails] = useState<Details | null>(null)
  const [branch, setBranch] = useState<string | null>(null)
  const language = useSyncExternalStore(onLanguageStatus, languageStatus)

  useEffect(() => {
    if (!code) return
    const update = (): void => setDetails(detailsOf(code))
    update()
    const listeners = [
      code.onDidChangeModel(update),
      code.onDidChangeCursorPosition(update),
      code.onDidChangeModelContent(update),
      code.onDidChangeModelOptions(update)
    ]
    return () => listeners.forEach((listener) => listener.dispose())
  }, [code])

  // The branch can change in another app, so check again when the window comes back.
  useEffect(() => {
    let live = true
    const update = (): void =>
      void window.embed.gitBranch().then((next) => live && setBranch(next), () => live && setBranch(null))
    update()
    window.addEventListener('focus', update)
    return () => {
      live = false
      window.removeEventListener('focus', update)
    }
  }, [gitChange, sketch])

  return (
    <footer className="status-bar" aria-label="File details">
      {language.status === 'starting' && <span>Starting suggestions…</span>}
      {language.reason && <span title={language.reason}>Suggestions off</span>}
      {details && (
        <>
          <span title="Line endings">{details.eol}</span>
          <span title="Line and column">{details.position}</span>
          <span title="Text encoding">UTF8</span>
          <span title="Indentation">{details.indent}</span>
        </>
      )}
      {branch && <span className="branch" title="Git branch"><GitBranch size={13} aria-hidden /><span>{branch}</span></span>}
    </footer>
  )
}
