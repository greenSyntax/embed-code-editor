import { useEffect, useState } from 'react'
import { FileArchive, RefreshCw } from 'lucide-react'
import type { CatalogLibrary, InstalledLibrary, LibrariesState } from '../../shared/api'
import { sizeText, TaskStatus, useTask } from './task'

interface Props {
  visible: boolean
  state: LibrariesState | null
  query: string
  onChange: (state: LibrariesState) => void
  onError: (error: unknown) => void
  onSuccess: (text: string) => void
  /** Null when no source file is open. */
  onInclude: ((headers: string[]) => void) | null
}

export function Libraries({ visible, state, query, onChange, onError, onSuccess, onInclude }: Props): React.JSX.Element {
  const { task, progress, run } = useTask(onChange, onError, onSuccess)
  const [found, setFound] = useState<{ query: string; items: CatalogLibrary[] } | null>(null)
  const text = query.trim()
  const needsRefresh = visible && state?.needsRefresh
  const catalogSize = state?.catalogSize

  useEffect(() => {
    if (needsRefresh) void run('Getting the library list', window.embed.refreshLibraries)
  }, [needsRefresh, run])

  useEffect(() => {
    if (!visible || !text) return setFound(null)
    let stale = false
    const timer = setTimeout(() => {
      window.embed.searchLibraries(text).then(
        (items) => { if (!stale) setFound({ query: text, items }) },
        (error) => { if (!stale) onError(error) }
      )
    }, 150)
    return () => {
      stale = true
      clearTimeout(timer)
    }
    // onError only reports, so a new one shouldn't repeat the search.
  }, [visible, text, catalogSize])

  if (!state) return <p className="empty">Loading libraries…</p>

  const words = text.toLowerCase().split(/\s+/)
  const matches = (item: InstalledLibrary): boolean => {
    const everything = `${item.name} ${item.author} ${item.sentence} ${item.includes.join(' ')}`.toLowerCase()
    return words.every((word) => everything.includes(word))
  }
  const installed = state.installed.filter(matches)
  const names = new Set(state.installed.map((item) => item.name))
  const available = found?.items.filter((item) => !names.has(item.name)) ?? []
  const install = (name: string, update = false): void =>
    void run(
      `${update ? 'Updating' : 'Installing'} ${name}`,
      () => window.embed.installLibrary(name),
      `${name} ${update ? 'updated' : 'installed'}`,
      true
    )

  return (
    <div className="boards">
      <TaskStatus task={task} progress={progress} />
      <h2>
        Installed
        <button className="icon" title="Import a ZIP file" aria-label="Import a ZIP file" disabled={!!task}
          onClick={() => void run('Importing library', window.embed.importLibrary, 'Library imported')}>
          <FileArchive size={15} />
        </button>
      </h2>
      {installed.length === 0 && <p className="empty">{text ? 'No installed libraries match.' : 'No libraries installed yet.'}</p>}
      <ul>
        {installed.map((item) => (
          <li key={item.name} className="package">
            <strong>{item.name}</strong>
            <small>{[item.author.replace(/\s*<.*?>/g, ''), item.version].filter(Boolean).join(' · ')}</small>
            {item.update && (
              <button className="small" disabled={!!task} onClick={() => install(item.name, true)}>Update to {item.update}</button>
            )}
            {onInclude && item.includes.length > 0 && (
              <button className="small" title={item.includes.join(', ')} aria-label={`Include ${item.name}`} onClick={() => onInclude(item.includes)}>Include</button>
            )}
            <button className="small" disabled={!!task} aria-label={`Remove ${item.name}`}
              onClick={() => void run(`Removing ${item.name}`, () => window.embed.removeLibrary(item.name), `${item.name} removed`)}>
              Remove
            </button>
          </li>
        ))}
      </ul>
      <h2>
        Available
        <button className="icon" title="Update library list" aria-label="Update library list" disabled={!!task}
          onClick={() => void run('Updating library list', window.embed.refreshLibraries, 'Library list updated')}>
          <RefreshCw size={14} />
        </button>
      </h2>
      {!text && <p className="empty">Search {state.catalogSize.toLocaleString()} libraries by name, author or header.</p>}
      {text && found?.query === text && available.length === 0 && <p className="empty">No other libraries match.</p>}
      <ul>
        {available.map((item) => (
          <li key={item.name} className="package">
            <strong>{item.name}</strong>
            <small>{item.author.replace(/\s*<.*?>/g, '')} · {item.version} · {sizeText(item.size)}</small>
            <small className="about" title={item.sentence}>{item.sentence}</small>
            {item.dependencies.length > 0 && <small className="about">Also installs {item.dependencies.join(', ')}</small>}
            <button className="small" disabled={!!task} aria-label={`Install ${item.name}`} onClick={() => install(item.name)}>Install</button>
          </li>
        ))}
      </ul>
    </div>
  )
}
