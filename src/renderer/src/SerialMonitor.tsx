import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ChevronDown, ChevronUp, Clock, Download, Filter, Plug, Search, SendHorizontal, Trash2, Unplug } from 'lucide-react'
import { BAUD_RATES, type Device } from '../../shared/api'
import { shortPort } from './Devices'
import { changePreference, usePreferences } from './preferences'
import { addSentText, cleanLine, clearSerialLog, connectByItself, leaveAlone, onSerialChange, serialLog, serialStatus, type LogLine } from './serial'

export const LINE_ENDINGS: Record<string, string> = { '\n': 'New line', '\r': 'Carriage return', '\r\n': 'Both', '': 'No line ending' }
/** More rows than this would slow the page down. The saved log has them all. */
const MAX_ROWS = 1000

const pad = (value: number, length = 2): string => String(value).padStart(length, '0')
function timeText(time: number): string {
  const date = new Date(time)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`
}

/** Remembers a choice between runs. */
function useSaved(key: string, first: string): [string, (value: string) => void] {
  const [value, setValue] = useState(() => localStorage.getItem(key) ?? first)
  return [value, (next) => { setValue(next); localStorage.setItem(key, next) }]
}

function highlight(text: string, search: string): React.ReactNode {
  if (!search) return text
  const parts: React.ReactNode[] = []
  const lower = text.toLowerCase()
  let from = 0
  for (let at = lower.indexOf(search); at >= 0; at = lower.indexOf(search, from)) {
    parts.push(text.slice(from, at), <mark key={at}>{text.slice(at, at + search.length)}</mark>)
    from = at + search.length
  }
  return [...parts, text.slice(from)]
}

interface RowProps {
  line: LogLine
  search: string
  current: boolean
  times: boolean
}
const Row = memo(function Row({ line, search, current, times }: RowProps): React.JSX.Element {
  return (
    <div className="log-line" data-sent={line.sent} data-current={current} data-line={line.id}>
      {times && <time>{timeText(line.time)}</time>}
      <span>{line.sent && '→ '}{highlight(cleanLine(line.text), search)}</span>
    </div>
  )
})

interface Props {
  target: Device | null
  /** Filled with a way to get the log as text, for the console's copy button. */
  logText: React.RefObject<(() => string) | null>
  /** Shows how to choose a device when there is no clear one. */
  onNeedDevice: () => void
  onError: (error: unknown) => void
  onSuccess: (text: string) => void
}

export function SerialMonitor({ target, logText, onNeedDevice, onError, onSuccess }: Props): React.JSX.Element {
  const log = useSyncExternalStore(onSerialChange, serialLog)
  const state = useSyncExternalStore(onSerialChange, serialStatus)
  const { baud, lineEnding: ending, autoConnect } = usePreferences()
  const [times, setTimes] = useSaved('serial-times', 'no')
  const [filter, setFilter] = useState('')
  const [query, setQuery] = useState('')
  const [currentId, setCurrentId] = useState<number | null>(null)
  const [message, setMessage] = useState('')
  const list = useRef<HTMLDivElement>(null)
  // Follows new lines until the person scrolls up to read.
  const following = useRef(true)

  const search = query.toLowerCase()
  const matching = useMemo(() => {
    const start = filter.trim().toLowerCase()
    const all = log.last ? [...log.lines, log.last] : log.lines
    return start ? all.filter((line) => cleanLine(line.text).trimStart().toLowerCase().startsWith(start)) : all
  }, [log, filter])
  const shown = matching.length > MAX_ROWS ? matching.slice(-MAX_ROWS) : matching
  const found = useMemo(
    () => (search ? shown.filter((line) => cleanLine(line.text).toLowerCase().includes(search)).map((line) => line.id) : []),
    [matching, search]
  )
  const position = currentId === null ? -1 : found.indexOf(currentId)

  useLayoutEffect(() => {
    if (following.current && list.current) list.current.scrollTop = list.current.scrollHeight
  }, [log, filter, times])

  const address = target?.address
  useEffect(() => {
    if (!address || !autoConnect) return
    // Clears "Connect your board". If it was unplugged in the meantime, there is nothing to report.
    connectByItself(address, baud).then((opened) => { if (opened) onError(null) }, () => {})
    // Changing the speed connects again by itself.
  }, [address, autoConnect])

  const attempt = (action: () => Promise<unknown>): void => void action().catch(onError)
  const connect = (speed: number): void => {
    const port = state.status === 'off' ? target?.address : state.port
    if (!port) return onNeedDevice()
    leaveAlone(false)
    onError(null)
    attempt(() => window.embed.openSerial(port, speed))
  }
  const send = (): void => {
    if (state.status !== 'connected') return
    attempt(async () => {
      await window.embed.sendSerial(message + ending)
      addSentText(message)
      setMessage('')
    })
  }
  /** Every line that passes the filter, also those too old to be shown. */
  const asText = (): string => matching
    .map((line) => `${times === 'yes' ? `${timeText(line.time)}  ` : ''}${line.sent ? '→ ' : ''}${cleanLine(line.text)}\n`)
    .join('')
  useEffect(() => {
    logText.current = asText
    return () => { logText.current = null }
  })
  const save = (): void => attempt(async () => {
    if (await window.embed.saveSerialLog(asText())) onSuccess('Log saved')
  })
  /** Moves between matches. The first step goes to the newest one. */
  const step = (by: 1 | -1): void => {
    if (!found.length) return
    const next = found[position < 0 ? found.length - 1 : (position + by + found.length) % found.length]!
    following.current = false
    setCurrentId(next)
    list.current?.querySelector(`[data-line="${next}"]`)?.scrollIntoView({ block: 'center' })
  }

  const port = shortPort(state.port ?? target?.address ?? '')
  const status = {
    off: state.error ?? 'Not connected',
    connecting: `Connecting to ${port}…`,
    connected: `Connected to ${port}`,
    waiting: `Waiting for ${port}…`
  }[state.status]

  return (
    <div className="serial">
      <div className="serial-bar">
        {state.status === 'off' ? (
          <button className="small" onClick={() => connect(baud)}><Plug size={13} aria-hidden /> Connect</button>
        ) : (
          <button className="small" onClick={() => { leaveAlone(true); attempt(window.embed.closeSerial) }}><Unplug size={13} aria-hidden /> Disconnect</button>
        )}
        <span className="select">
          <select
            aria-label="Baud rate"
            title="Speed in baud. It must match Serial.begin in the sketch."
            value={baud}
            onChange={(event) => {
              const speed = Number(event.target.value)
              attempt(() => changePreference('baud', speed))
              if (state.status !== 'off') connect(speed)
            }}
          >
            {BAUD_RATES.map((rate) => <option key={rate} value={rate}>{rate}</option>)}
          </select>
          <ChevronDown size={13} aria-hidden />
        </span>
        <label className="field" title="Show only lines that start with this text, such as [LOG]">
          <Filter size={13} aria-hidden />
          <input
            value={filter}
            placeholder="Filter"
            aria-label="Filter lines by how they start"
            onChange={(event) => setFilter(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Escape') setFilter('') }}
          />
        </label>
        <label className="field" title="Highlight text. Enter goes to the previous match, Shift+Enter to the next.">
          <Search size={13} aria-hidden />
          <input
            value={query}
            placeholder="Search"
            aria-label="Search the log"
            onChange={(event) => { setQuery(event.target.value); setCurrentId(null) }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setQuery('')
              if (event.key === 'Enter') step(event.shiftKey ? 1 : -1)
            }}
          />
          {search && <small role="status">{found.length ? `${position < 0 ? '' : `${position + 1}/`}${found.length}` : 'None'}</small>}
        </label>
        {search && (
          <>
            <button className="icon step-match" title="Previous match" aria-label="Previous match" disabled={!found.length} onClick={() => step(-1)}><ChevronUp size={15} /></button>
            <button className="icon step-match" title="Next match" aria-label="Next match" disabled={!found.length} onClick={() => step(1)}><ChevronDown size={15} /></button>
          </>
        )}
        <span className="serial-tools">
          <button className="icon" title="Show times" aria-label="Show times" aria-pressed={times === 'yes'} onClick={() => setTimes(times === 'yes' ? 'no' : 'yes')}><Clock size={15} /></button>
          <button className="icon" title="Save log" aria-label="Save log" disabled={!matching.length} onClick={save}><Download size={15} /></button>
          <button className="icon" title="Clear log" aria-label="Clear log" disabled={!log.lines.length && !log.last} onClick={clearSerialLog}><Trash2 size={15} /></button>
        </span>
      </div>
      <div
        className="log"
        ref={list}
        role="log"
        aria-label="Messages from the board"
        aria-live="off"
        tabIndex={0}
        onScroll={({ currentTarget: { scrollTop, scrollHeight, clientHeight } }) => {
          following.current = scrollHeight - scrollTop - clientHeight < 24
        }}
      >
        {matching.length > MAX_ROWS && <p>Showing the last {MAX_ROWS.toLocaleString()} lines. Save the log to see all {matching.length.toLocaleString()}.</p>}
        {!matching.length && (
          <p>{log.lines.length || log.last ? 'No lines start with that text.'
            : state.status === 'connected' ? `Connected. Nothing received yet. The sketch needs Serial.begin(${baud}) in setup().`
            : state.error ? state.error
            : 'Messages from your board will appear here.'}</p>
        )}
        {shown.map((line) => <Row key={line.id} line={line} search={search} current={line.id === currentId} times={times === 'yes'} />)}
      </div>
      <form className="serial-bar" onSubmit={(event) => { event.preventDefault(); send() }}>
        <label className="field wide">
          <input value={message} placeholder="Send a message to the board" aria-label="Message to send" onChange={(event) => setMessage(event.target.value)} />
        </label>
        <span className="select">
          <select aria-label="Line ending" title="Added to the end of each message" value={ending} onChange={(event) => { const { value } = event.target; attempt(() => changePreference('lineEnding', value)) }}>
            {Object.entries(LINE_ENDINGS).map(([value, name]) => <option key={name} value={value}>{name}</option>)}
          </select>
          <ChevronDown size={13} aria-hidden />
        </span>
        <button className="icon" title="Send" aria-label="Send" disabled={state.status !== 'connected'}><SendHorizontal size={15} /></button>
        <span className="serial-status" role="status"><i className="light" data-on={state.status === 'connected'} aria-hidden /> {status}</span>
      </form>
    </div>
  )
}
