import { useState } from 'react'
import { Check, Wifi, X } from 'lucide-react'
import type { PisState } from '../../shared/pi'

interface Props {
  state: PisState
  /** Whether a Python project is open, which is what Run starts on the Pi. */
  python: boolean
  onNewProject: () => void
  /** Called after a new Pi is added. */
  onConnected: () => void
  onChange: (state: PisState) => void
  onError: (problem: unknown) => void
  onSuccess: (text: string) => void
}

/** Green while the app is connected to the Pi. */
export const PiLight = ({ online }: { online: boolean }): React.JSX.Element => {
  const text = online ? 'Connected' : 'Not connected'
  return <i className="light" data-on={online} role="img" aria-label={text} title={text} />
}

/** The Raspberry Pis that run Python projects, and the form that adds one. */
export function Pis({ state, python, onNewProject, onConnected, onChange, onError, onSuccess }: Props): React.JSX.Element {
  const chosen = state.pis.find((pi) => pi.id === state.chosen)
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [host, setHost] = useState('raspberrypi.local')
  const [user, setUser] = useState('')
  const [password, setPassword] = useState('')

  const change = async (work: () => Promise<PisState>): Promise<PisState | null> => {
    onError(null)
    setBusy(true)
    try {
      const next = await work()
      onChange(next)
      return next
    } catch (problem) {
      onError(problem)
      return null
    } finally {
      setBusy(false)
    }
  }
  const add = async (): Promise<void> => {
    const next = await change(() => window.embed.addPi(host, user, password))
    // Kept only until the first try, whether or not it worked.
    setPassword('')
    if (!next) return
    setAdding(false)
    onConnected()
    onSuccess(`Connected to ${next.pis.find((pi) => pi.id === next.chosen)!.name}`)
  }

  return (
    <section className="pis" aria-label="Raspberry Pi">
      <h2>Raspberry Pi over Wi-Fi</h2>
      {state.pis.length > 0 && (
        <ul>
          {state.pis.map((pi) => (
            <li key={pi.id}>
              <button className="device" aria-pressed={pi.id === state.chosen} title="Run Python projects on this Pi" onClick={() => void change(() => window.embed.choosePi(pi.id))}>
                {pi.id === state.chosen && <PiLight online={pi.id === state.online} />}
                <span>
                  <strong>{pi.name}</strong>
                  <span className="port">{pi.user}@{pi.host}</span>
                </span>
                <Wifi size={16} aria-hidden />
                {pi.id === state.chosen && <Check size={16} aria-hidden />}
              </button>
              <button className="icon" title="Remove" aria-label={`Remove ${pi.name}`} disabled={busy}
                onClick={() => void change(() => window.embed.removePi(pi.id)).then((next) => next && onSuccess(`${pi.name} removed`))}>
                <X size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <form onSubmit={(event) => { event.preventDefault(); void add() }}>
          <label>Address<input value={host} autoFocus spellCheck={false} onChange={(event) => setHost(event.target.value)} /></label>
          <label>User name<input value={user} spellCheck={false} autoCapitalize="off" onChange={(event) => setUser(event.target.value)} /></label>
          <label>Password<input type="password" value={password} placeholder="Empty to use your SSH key" onChange={(event) => setPassword(event.target.value)} /></label>
          <small>Leave the password empty if this computer's SSH key can already sign in. A password is used once and never saved. The Pi needs SSH turned on, and both must be on the same network.</small>
          <div>
            <button className="small" disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</button>
            <button className="small" type="button" disabled={busy} onClick={() => { setAdding(false); setPassword('') }}>Cancel</button>
          </div>
        </form>
      ) : (
        <>
          {!state.pis.length && <p className="empty">Runs Python projects on a Pi Zero W, 3, 4, 5 or similar.</p>}
          <button className="small add" onClick={() => setAdding(true)}>Add Raspberry Pi</button>
        </>
      )}
      {chosen && !python && !adding && (
        <>
          <p className="empty">Run starts a Python project on this Pi. A sketch is for a board.</p>
          <button className="small add" onClick={onNewProject}>New Python project</button>
        </>
      )}
    </section>
  )
}
