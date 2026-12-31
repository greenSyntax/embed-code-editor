import { Fragment, useCallback, useEffect, useState } from 'react'
import { ChevronDown, File, FileText, Folder, LoaderCircle, Plus, RotateCcw } from 'lucide-react'
import { fromPiTab, piTab, type Pi, type PiFile } from '../../shared/pi'
import { PiLight } from './Pis'
import { fileName, NameBox, type NewName, type Renaming } from './Files'

interface Props {
  pi: Pi
  online: boolean
  /** The open tab. */
  active: string | null
  onOpen: (tab: string) => void
  /** Renames open tabs of a file, or of everything in a folder. */
  onMoved: (before: string, after: string) => void
  /** Closes those tabs. */
  onDeleted: (tab: string) => void
  onError: (problem: unknown) => void
  onSuccess: (text: string) => void
}

const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const inside = (folder: string, name: string): string => (folder ? `${folder}/${name}` : name)

/** What was shown last, so it is there at once when the person comes back to this view. */
const last = new Map<string, { lists: Record<string, PiFile[]>; open: string[] }>()

/** The files in a Raspberry Pi's home folder. Folders are read when they are opened. */
export function PiFiles({ pi, online, active, onOpen, onMoved, onDeleted, onError, onSuccess }: Props): React.JSX.Element {
  const [lists, setLists] = useState<Record<string, PiFile[]>>(() => last.get(pi.id)?.lists ?? {})
  const [open, setOpen] = useState<string[]>(() => last.get(pi.id)?.open ?? [])
  const [loading, setLoading] = useState(0)
  const [menu, setMenu] = useState<string | null>(null)
  const [adding, setAdding] = useState<NewName | null>(null)
  const [renaming, setRenaming] = useState<Renaming | null>(null)
  useEffect(() => void last.set(pi.id, { lists, open }), [lists, open, pi.id])

  const run = useCallback(async (work: () => Promise<void>) => {
    onError(null)
    setLoading((count) => count + 1)
    try {
      await work()
    } catch (problem) {
      onError(problem)
    } finally {
      setLoading((count) => count - 1)
    }
  // Only passes things on, and is new every time.
  }, [])
  const read = useCallback(async (folder: string) => {
    const files = await window.embed.piFiles(pi.id, folder)
    setLists((all) => ({ ...all, [folder]: files }))
  }, [pi.id])
  /** Reads the home folder and every open folder again. One that is gone is closed. */
  const refresh = useCallback(() => run(async () => {
    await read('')
    await Promise.all((last.get(pi.id)?.open ?? []).map((folder) =>
      read(folder).catch(() => setOpen((all) => all.filter((path) => path !== folder)))))
  }), [pi.id, read, run])
  useEffect(() => void refresh(), [refresh])

  const show = (folder: string): void => {
    if (!folder || open.includes(folder)) return
    setOpen((all) => [...all, folder])
    void run(() => read(folder))
  }
  const toggle = (folder: string): void =>
    open.includes(folder) ? setOpen((all) => all.filter((path) => path !== folder)) : show(folder)

  const add = (): void => {
    if (!adding) return
    const { folder, kind } = adding
    const name = adding.name.trim()
    if (!name) return setAdding(null)
    void run(async () => {
      await window.embed.createPiFile(pi.id, folder, name, kind)
      setAdding(null)
      await read(folder)
      if (kind === 'file') onOpen(piTab(pi.id, inside(folder, name)))
    })
  }
  const rename = (): void => {
    if (!renaming) return
    const { path } = renaming
    const name = renaming.name.trim()
    if (!name || name === fileName(path)) return setRenaming(null)
    void run(async () => {
      const after = inside(folderOf(path), name)
      await window.embed.renamePiFile(pi.id, path, name)
      onMoved(piTab(pi.id, path), piTab(pi.id, after))
      setRenaming(null)
      setOpen((all) => all.filter((folder) => folder !== path && !folder.startsWith(`${path}/`)))
      await read(folderOf(path))
      onSuccess(`Renamed to ${name}`)
    })
  }
  const choose = async (path: string, folder: boolean): Promise<void> => {
    setMenu(path)
    const action = await window.embed.piMenu(path, folder).catch(onError)
    setMenu(null)
    if (!action) return
    if (action === 'rename') return setRenaming({ path, name: fileName(path) })
    if (action !== 'delete') {
      setRenaming(null)
      show(path)
      return setAdding({ folder: path, kind: action, name: '' })
    }
    void run(async () => {
      if (!(await window.embed.deletePiFile(pi.id, path))) return
      onDeleted(piTab(pi.id, path))
      await read(folderOf(path))
      onSuccess(`Deleted ${fileName(path)} from the Pi`)
    })
  }

  const chosen = active ? fromPiTab(active) : null
  const nameBox = (path: string): React.JSX.Element => (
    <NameBox label="New name" value={renaming!.name} usual={fileName(path)} onChange={(name) => setRenaming({ path, name })} onDone={rename} onCancel={() => setRenaming(null)} />
  )
  const contents = (folder: string): React.JSX.Element => (
    <>
      {adding?.folder === folder && (
        <li>
          <NameBox
            label={adding.kind === 'folder' ? 'New folder name' : 'New file name'} value={adding.name} example={adding.kind === 'folder' ? 'projects' : 'sensor.py'}
            onChange={(name) => setAdding({ ...adding, name })} onDone={add} onCancel={() => setAdding(null)}
          />
        </li>
      )}
      {lists[folder]?.map((item) => {
        const path = inside(folder, item.name)
        const Icon = item.folder ? Folder : /\.(md|txt)$/i.test(path) ? FileText : File
        const isOpen = item.folder && open.includes(path)
        const onContextMenu = (event: React.MouseEvent): void => { event.preventDefault(); void choose(path, item.folder) }
        if (renaming?.path === path) return <li key={path}>{nameBox(path)}</li>
        if (!item.folder) {
          return (
            <li key={path}>
              <button className="file" title={path} data-menu={path === menu} aria-current={chosen?.id === pi.id && chosen.path === path}
                onClick={() => onOpen(piTab(pi.id, path))} onContextMenu={onContextMenu}>
                <Icon size={15} strokeWidth={1.7} aria-hidden /><span>{item.name}</span>
              </button>
            </li>
          )
        }
        return (
          <Fragment key={path}>
            <li className="folder" data-menu={path === menu} onContextMenu={onContextMenu}>
              <button className="file" title={path} aria-expanded={isOpen} onClick={() => toggle(path)}>
                <ChevronDown size={13} aria-hidden /><Icon size={15} strokeWidth={1.7} aria-hidden /><span>{item.name}</span>
              </button>
              <button className="icon" title={`Add to ${item.name}`} aria-label={`Add to ${path} on the Pi`} onClick={() => void choose(path, true)}><Plus size={14} /></button>
            </li>
            {isOpen && <li><ul className="inside" aria-label={path}>{contents(path)}</ul></li>}
          </Fragment>
        )
      })}
      {lists[folder]?.length === 0 && adding?.folder !== folder && <li className="empty">Empty</li>}
    </>
  )

  return (
    <section className="pis pi-files" aria-label="Files on the Raspberry Pi">
      <header>
        <PiLight online={online} />
        <h2 title={`${pi.user}@${pi.host}`}>{pi.name}</h2>
        {loading > 0 && <LoaderCircle className="spin" size={14} role="img" aria-label="Loading files" />}
        <button className="icon" title="Refresh" aria-label="Refresh files on the Pi" disabled={loading > 0} onClick={() => void refresh()}><RotateCcw size={14} /></button>
        <button className="icon" title="New file or folder on the Pi" aria-label="New file or folder on the Pi" onClick={() => void choose('', true)}><Plus size={15} /></button>
      </header>
      {!lists[''] && !loading && <p className="empty">The files could not be read. Press Refresh to try again.</p>}
      <ul>{contents('')}</ul>
    </section>
  )
}
