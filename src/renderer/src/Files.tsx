import { Fragment, useState } from 'react'
import { ChevronDown, File, FileText, Folder, Plus } from 'lucide-react'
import type { NewItem, Sketch } from '../../shared/api'

export const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')))

export interface NewName { folder: string; kind: NewItem; name: string }
export interface Renaming { path: string; name: string }

const example = (kind: NewItem, sketch: Sketch): string => (kind === 'folder' ? 'src' : sketch.kind === 'python' ? 'sensor.py' : 'sensor.cpp')

interface Props {
  sketch: Sketch
  query: string
  /** Files that match the search. */
  matches: string[]
  active: string | null
  /** The file or folder whose menu is open. */
  menu: string | null
  adding: NewName | null
  renaming: Renaming | null
  onAdding: (next: NewName | null) => void
  onRenaming: (next: Renaming | null) => void
  onAdd: () => void
  onRename: () => void
  onOpen: (path: string) => void
  onFileMenu: (path: string) => void
  onFolderMenu: (path: string) => void
}

/** The box for a new name. Enter accepts it and Escape cancels. */
export function NameBox({ label, value, usual = '', example, onChange, onDone, onCancel }: {
  label: string; value: string; usual?: string; example?: string
  onChange: (text: string) => void; onDone: () => void; onCancel: () => void
}): React.JSX.Element {
  return (
    <input
      className="new-file"
      autoFocus
      value={value}
      placeholder={example}
      aria-label={label}
      // Selects the name without its ending, as Finder does.
      onFocus={({ target }) => target.setSelectionRange(0, target.value.includes('.') ? target.value.lastIndexOf('.') : target.value.length)}
      onChange={(event) => onChange(event.target.value)}
      onBlur={() => { if (!value.trim() || value === usual) onCancel() }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onDone()
        if (event.key === 'Escape') onCancel()
      }}
    />
  )
}

/** The sketch's files and folders. A search shows a plain list of the files that match. */
export function Files({ sketch, query, matches, active, menu, adding, renaming, onAdding, onRenaming, onAdd, onRename, onOpen, onFileMenu, onFolderMenu }: Props): React.JSX.Element {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())
  const setOpen = (path: string, open: boolean): void => setClosed((all) => {
    const next = new Set(all)
    if (open) next.delete(path)
    else next.add(path)
    return next
  })

  const nameBox = (path: string, label: string): React.JSX.Element => (
    <NameBox label={label} value={renaming!.name} usual={fileName(path)} onChange={(name) => onRenaming({ path, name })} onDone={onRename} onCancel={() => onRenaming(null)} />
  )
  const file = (path: string, text: string): React.JSX.Element => {
    const Icon = /\.(md|txt)$/i.test(path) ? FileText : File
    return (
      <li key={path}>
        {renaming?.path === path ? nameBox(path, 'File name') : (
          <button
            className="file"
            aria-current={path === active}
            data-menu={path === menu}
            title={path}
            onClick={() => onOpen(path)}
            onContextMenu={(event) => { event.preventDefault(); onFileMenu(path) }}
          >
            <Icon size={15} strokeWidth={1.7} aria-hidden />
            <span>{text}</span>
          </button>
        )}
      </li>
    )
  }
  const contents = (folder: string): React.JSX.Element => (
    <>
      {adding?.folder === folder && (
        <li>
          <NameBox
            label={adding.kind === 'folder' ? 'New folder name' : 'New file name'}
            value={adding.name}
            example={example(adding.kind, sketch)}
            onChange={(name) => onAdding({ ...adding, name })}
            onDone={onAdd}
            onCancel={() => onAdding(null)}
          />
        </li>
      )}
      {sketch.files.filter((path) => folderOf(path) === folder).map((path) => file(path, fileName(path)))}
      {sketch.folders.filter((path) => folderOf(path) === folder).map((path) => {
        // A folder always opens to show a name being typed in it.
        const open = !closed.has(path) || adding?.folder === path
        return (
          <Fragment key={path}>
            <li className="folder" data-menu={path === menu} onContextMenu={(event) => { event.preventDefault(); onFolderMenu(path) }}>
              {renaming?.path === path ? nameBox(path, 'Folder name') : (
                <>
                  <button className="file" title={path} aria-expanded={open} onClick={() => setOpen(path, !open)}>
                    <ChevronDown size={13} aria-hidden />
                    <Folder size={15} strokeWidth={1.7} aria-hidden />
                    <span>{fileName(path)}</span>
                  </button>
                  <button className="icon" title={`Add to ${fileName(path)}`} aria-label={`Add to ${path}`} onClick={() => { setOpen(path, true); onFolderMenu(path) }}>
                    <Plus size={14} />
                  </button>
                </>
              )}
            </li>
            {open && <li><ul className="inside" aria-label={path}>{contents(path)}</ul></li>}
          </Fragment>
        )
      })}
    </>
  )

  return (
    <ul>
      {query ? matches.map((path) => file(path, path)) : contents('')}
      {query && matches.length === 0 && <li className="empty">No files match.</li>}
    </ul>
  )
}
