import { useEffect, useRef, useState } from 'react'
import { ChevronDown, X } from 'lucide-react'
import appIcon from '../../../build/icon.png'
import { version } from '../../../package.json'
import { CONTACT_EMAIL, PROJECT_PAGE, type StorageUse } from '../../shared/api'
import { CHOICES, type Preferences } from '../../shared/preferences'
import { changePreference, usePreferences } from './preferences'
import { LINE_ENDINGS } from './SerialMonitor'
import { sizeText } from './task'

type KeysOf<Type> = { [Key in keyof Preferences]: Preferences[Key] extends Type ? Key : never }[keyof Preferences]

const WARNINGS: Record<string, string> = { none: 'None', default: 'Default', more: 'More', all: 'All' }

const SECTIONS = ['Editor', 'Code help', 'Build', 'Serial Monitor', 'Storage', 'About us'] as const

interface Props {
  onClose: () => void
  onError: (error: unknown) => void
  onSuccess: (text: string) => void
}

export function Settings({ onClose, onError, onSuccess }: Props): React.JSX.Element {
  const values = usePreferences()
  const [section, setSection] = useState<(typeof SECTIONS)[number]>('Editor')
  const popup = useRef<HTMLDivElement>(null)
  useEffect(() => popup.current?.focus(), [])
  // On the window, because the focus can leave the pop-up when a button in it turns off.
  useEffect(() => {
    const close = (event: KeyboardEvent): void => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [onClose])
  const [storage, setStorage] = useState<StorageUse | null>(null)
  const [clearing, setClearing] = useState(false)
  useEffect(() => {
    let live = true
    window.embed.storageUse().then((next) => { if (live) setStorage(next) }, onError)
    return () => { live = false }
  }, [])

  const change = <Key extends keyof Preferences>(key: Key, value: Preferences[Key]): void => {
    onError(null)
    changePreference(key, value).catch(onError)
  }
  const toggle = (key: KeysOf<boolean>, label: string, note?: string): React.JSX.Element => (
    <label className="setting">
      <span>{label}{note && <small>{note}</small>}</span>
      <input type="checkbox" role="switch" className="switch" checked={values[key]} onChange={(event) => change(key, event.target.checked)} />
    </label>
  )
  const choice = <Key extends KeysOf<number> | KeysOf<string>>(
    key: Key, label: string, text: (value: Preferences[Key]) => string, note?: string
  ): React.JSX.Element => {
    const options = CHOICES[key] as readonly Preferences[Key][]
    return (
      <label className="setting">
        <span>{label}{note && <small>{note}</small>}</span>
        <span className="select">
          <select value={options.indexOf(values[key])} onChange={(event) => change(key, options[Number(event.target.value)]!)}>
            {options.map((value, index) => <option key={index} value={index}>{text(value)}</option>)}
          </select>
          <ChevronDown size={13} aria-hidden />
        </span>
      </label>
    )
  }
  const clear = async (): Promise<void> => {
    onError(null)
    setClearing(true)
    try {
      const freed = storage?.downloads ?? 0
      setStorage(await window.embed.clearDownloads())
      onSuccess(`Freed ${sizeText(freed)}`)
    } catch (error) {
      onError(error)
    } finally {
      setClearing(false)
    }
  }

  return (
    <div className="backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div
        className="settings" role="dialog" aria-modal="true" aria-label="Settings" tabIndex={-1} ref={popup}
      >
        <nav aria-label="Settings sections">
          <h1>Settings</h1>
          {SECTIONS.map((name) => (
            <button key={name} className="file" aria-current={name === section} onClick={() => setSection(name)}>{name}</button>
          ))}
        </nav>
        <div className="settings-body">
          <h2>{section}</h2>
          {section === 'Editor' && (
            <>
              {choice('fontSize', 'Font size', String)}
              {choice('tabSize', 'Tab size', (size) => `${size} spaces`, 'Files that already use another size keep it.')}
              {toggle('wordWrap', 'Wrap long lines')}
              {toggle('autoSave', 'Save automatically')}
            </>
          )}
          {section === 'Code help' && (
            <>
              {toggle('suggestions', 'Suggestions while typing')}
              {toggle('liveErrors', 'Errors while typing')}
            </>
          )}
          {section === 'Build' && (
            <>
              {choice('warnings', 'Compiler warnings', (level) => WARNINGS[level]!)}
              {toggle('fullOutput', 'Show every build step')}
            </>
          )}
          {section === 'Serial Monitor' && (
            <>
              {choice('baud', 'Speed', String, 'Must match Serial.begin in the sketch.')}
              {choice('lineEnding', 'Line ending', (ending) => LINE_ENDINGS[ending]!)}
              {toggle('autoConnect', 'Connect automatically')}
            </>
          )}
          {section === 'Storage' && (
            <>
              <div className="setting">
                <span>Board packages<small>Remove them in Boards.</small></span>
                <span>{storage ? sizeText(storage.packages) : 'Measuring…'}</span>
              </div>
              <div className="setting">
                <span>Leftover downloads<small>{storage ? (storage.downloads ? `${sizeText(storage.downloads)}. Safe to clear.` : 'Nothing to clear.') : 'Measuring…'}</small></span>
                <button className="small" aria-label="Clear leftover downloads" disabled={clearing || !storage?.downloads} onClick={() => void clear()}>
                  {clearing ? 'Clearing…' : 'Clear'}
                </button>
              </div>
            </>
          )}
          {section === 'About us' && (
            <>
              <div className="about-us">
                <img src={appIcon} alt="" />
                <p>Embed Code Editor <small>{version}</small></p>
                <p><small>A free, open source code editor for Arduino, ESP32, ESP8266 and Raspberry Pi Pico.</small></p>
                <p><small>Questions or ideas? Write to us:</small></p>
                <a href={`mailto:${CONTACT_EMAIL}`} target="_blank" rel="noreferrer">{CONTACT_EMAIL}</a>
                <a href={PROJECT_PAGE} target="_blank" rel="noreferrer">Project on GitHub</a>
              </div>
            </>
          )}
        </div>
        <button className="icon" title="Close" aria-label="Close settings" onClick={onClose}><X size={16} /></button>
      </div>
    </div>
  )
}
