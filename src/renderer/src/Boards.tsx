import { useEffect, useState } from 'react'
import { ChevronDown, LoaderCircle, Plus, RefreshCw, X } from 'lucide-react'
import type { Board, BoardOption, BoardPackage, BoardsState } from '../../shared/api'
import { sizeText, TaskStatus, useTask } from './task'

interface Props {
  /** Finds out which board is connected. */
  onDetect: () => void
  detecting: boolean
  state: BoardsState | null
  query: string
  onChange: (state: BoardsState) => void
  onError: (error: unknown) => void
  onSuccess: (text: string) => void
}

export function Boards({ onDetect, detecting, state, query, onChange, onError, onSuccess }: Props): React.JSX.Element {
  const { task, progress, run } = useTask(onChange, onError, onSuccess)
  const [address, setAddress] = useState('')
  const [options, setOptions] = useState<BoardOption[]>([])
  const needsRefresh = state?.needsRefresh
  const fqbn = state?.board?.fqbn
  // Another version of the package can have other options.
  const version = state?.packages.find((item) => item.boards.some((board) => board.fqbn === fqbn))?.installed
  useEffect(() => {
    let current = true
    setOptions([])
    if (fqbn) void window.embed.boardOptions().then((next) => current && setOptions(next), () => {})
    return () => { current = false }
  }, [fqbn, version])
  useEffect(() => {
    if (needsRefresh) void run('Getting the list of boards', window.embed.refreshBoards)
  }, [needsRefresh, run])

  if (!state) return <p className="empty loading">Loading boards <LoaderCircle className="spin" size={14} aria-hidden /></p>

  const words = query.trim().toLowerCase()
  const has = (text: string): boolean => text.toLowerCase().includes(words)
  const matches = (item: BoardPackage): boolean =>
    has(item.name) || has(item.id) || has(item.maintainer) || [...item.boardNames, ...item.boards.map((board) => board.name)].some(has)
  const shown = words ? state.packages.filter(matches) : state.packages
  const installed = shown.filter((item) => item.installed)
  const available = shown.filter((item) => !item.installed)
  const popular = words ? available : available.filter((item) => item.featured)
  const others = words ? [] : available.filter((item) => !item.featured)

  const choose = (board: Board): void =>
    void run('Choosing board', async () => {
      await window.embed.chooseBoard(board)
      return { ...state, board }
    })

  const setOption = (id: string, value: string): void =>
    void run('Changing option', async () => {
      setOptions(await window.embed.setBoardOption(id, value))
      return null
    })

  const install = (item: BoardPackage): React.JSX.Element => (
    <li key={item.id} className="package">
      <strong>{item.name}</strong>
      <small>{item.maintainer} · {item.latest}{item.downloadBytes ? ` · about ${sizeText(item.downloadBytes)}` : ''}</small>
      <button className="small" disabled={!!task} aria-label={`Install ${item.name}`}
        onClick={() => void run(`Installing ${item.name}`, () => window.embed.installPackage(item.id), `${item.name} installed`, true)}>
        Install
      </button>
    </li>
  )

  return (
    <div className="boards">
      <TaskStatus task={task} progress={progress} />

      {!words && (
        <div className="detect-row">
          <small>Not sure which board you have?</small>
          <button className="small" disabled={detecting || !!task} onClick={onDetect}>{detecting ? 'Detecting…' : 'Detect'}</button>
        </div>
      )}

      {state.board && options.length > 0 && !words && (
        <details className="options">
          <summary>Options for {state.board.name}</summary>
          {options.map((option) => (
            <label key={option.id}>
              <small>{option.label}</small>
              <span className="select">
                <select value={option.value} disabled={!!task} onChange={(event) => setOption(option.id, event.target.value)}>
                  {option.values.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                </select>
                <ChevronDown size={13} aria-hidden />
              </span>
            </label>
          ))}
        </details>
      )}

      <h2>Installed</h2>
      {installed.length === 0 && <p className="empty">{words ? 'No installed boards match.' : 'No board packages installed yet.'}</p>}
      {installed.map((item) => {
        const boards = words && !has(item.name) ? item.boards.filter((board) => has(board.name)) : item.boards
        return (
          <details key={`${item.id}-${words !== ''}`} open={words !== '' || item.boards.some((board) => board.fqbn === state.board?.fqbn)}>
            <summary>{item.name} <small>{item.installed}</small></summary>
            <div className="package-actions">
              {item.latest && item.latest !== item.installed && (
                <button className="small" disabled={!!task} onClick={() => void run(`Installing ${item.name}`, () => window.embed.installPackage(item.id), `${item.name} installed`, true)}>
                  Update to {item.latest}
                </button>
              )}
              <button className="small" disabled={!!task} aria-label={`Remove ${item.name}`}
                onClick={() => void run(`Removing ${item.name}`, () => window.embed.removePackage(item.id), `${item.name} removed`)}>
                Remove
              </button>
            </div>
            <ul>
              {boards.map((board) => (
                <li key={board.fqbn}>
                  <button className="file" title={board.fqbn} aria-current={board.fqbn === state.board?.fqbn} onClick={() => choose(board)}>
                    <span>{board.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )
      })}

      {popular.length > 0 && <><h2>{words ? 'Available' : 'Popular'}</h2><ul>{popular.map(install)}</ul></>}
      {others.length > 0 && <details><summary>More packages ({others.length})</summary><ul>{others.map(install)}</ul></details>}

      <h2>
        Custom packages
        <button className="icon" title="Update package lists" aria-label="Update package lists" disabled={!!task}
          onClick={() => void run('Updating package lists', window.embed.refreshBoards, 'Package lists updated')}>
          <RefreshCw size={14} />
        </button>
      </h2>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (address.trim()) void run('Adding package list', () => window.embed.addBoardSource(address), 'Package list added').then((ok) => ok && setAddress(''))
        }}
      >
        <input value={address} placeholder="https://…/package_…_index.json" aria-label="Board package address" onChange={(event) => setAddress(event.target.value)} />
        <button className="icon" aria-label="Add package address" disabled={!!task}><Plus size={16} /></button>
      </form>
      <p className="empty"><small>Packages include programs that run on your computer. Add only addresses you trust.</small></p>
      <ul>
        {state.sources.map((url) => (
          <li key={url} className="source">
            <span title={url}>{url}</span>
            <button className="icon" aria-label={`Remove ${url}`} disabled={!!task} onClick={() => void run('Removing package list', () => window.embed.removeBoardSource(url))}><X size={14} /></button>
          </li>
        ))}
      </ul>
    </div>
  )
}
