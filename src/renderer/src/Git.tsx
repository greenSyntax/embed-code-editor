import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, GitBranch, LoaderCircle, Pencil, RefreshCw } from 'lucide-react'
import type { Sketch } from '../../shared/api'
import { serviceName, type GitFile, type GitState } from '../../shared/git'

interface Props {
  visible: boolean
  /** Changes when files were saved, added or removed, so the list is read again. */
  changes: string
  active: string | null
  /** Offers to save unsaved files. Gives the saved ones, or null if the person cancels. */
  onSettle: () => Promise<string[] | null>
  onOpen: (path: string) => void
  onPulled: (sketch: Sketch) => Promise<void>
  onChange: () => void
  onError: (problem: unknown) => void
  onSuccess: (text: string) => void
}

const MARKS: Record<GitFile['change'], [mark: string, meaning: string]> = {
  changed: ['M', 'Changed'], added: ['A', 'New'], deleted: ['D', 'Deleted'], renamed: ['R', 'Renamed'], conflict: ['!', 'Has conflicts']
}
/** How often the list is read again while it is open, to notice Git used in the Terminal. */
const CHECK_TIME = 4000

const commits = (count: number): string => `${count} ${count === 1 ? 'commit' : 'commits'}`

function AddressForm({ busy, action, note, optional, start = '', onSend, onCancel }: {
  busy: boolean; action: string; note: string; optional?: boolean; start?: string; onSend: (address: string) => void; onCancel?: () => void
}): React.JSX.Element {
  const [address, setAddress] = useState(start)
  return (
    <form onSubmit={(event) => { event.preventDefault(); onSend(address) }}>
      <label>GitHub address<input value={address} placeholder="https://github.com/you/project.git" spellCheck={false} onChange={(event) => setAddress(event.target.value)} /></label>
      <small>{note}</small>
      <div>
        <button className="small" disabled={busy || (!optional && !address.trim())}>{action}</button>
        {onCancel && <button className="small" type="button" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  )
}

function AuthorForm({ busy, onSend }: { busy: boolean; onSend: (name: string, email: string) => void }): React.JSX.Element {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  return (
    <form onSubmit={(event) => { event.preventDefault(); onSend(name, email) }}>
      <label>Your name<input value={name} onChange={(event) => setName(event.target.value)} /></label>
      <label>Your email<input value={email} spellCheck={false} onChange={(event) => setEmail(event.target.value)} /></label>
      <small>Git puts these on every commit you make, in all your projects. Anyone who can see the commits can read them.</small>
      <div><button className="small" disabled={busy || !name.trim() || !email.trim()}>Save</button></div>
    </form>
  )
}

/** The open sketch's changes, and the buttons that commit, push and pull them. */
export function Git({ visible, changes, active, onSettle, onOpen, onPulled, onChange, onError, onSuccess }: Props): React.JSX.Element {
  const [state, setState] = useState<GitState | null>(null)
  const [doing, setDoing] = useState<{ text: string; network: boolean } | null>(null)
  const [message, setMessage] = useState('')
  const [editing, setEditing] = useState(false)
  /** Files whose checkbox the person has used. The others follow `isChosen`. */
  const [picked, setPicked] = useState<Record<string, boolean>>({})
  const [failed, setFailed] = useState(false)
  const busy = useRef(false)
  const live = useRef(true)
  // Goes up with every change, so that an older reading can't replace a newer one.
  const turn = useRef(0)
  useEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])

  const read = useCallback(async () => {
    if (busy.current) return
    const mine = ++turn.current
    try {
      const next = await window.embed.gitState()
      if (!live.current || mine !== turn.current) return
      setState(next)
      setFailed(false)
    } catch (problem) {
      if (!live.current || mine !== turn.current) return
      // Said once, not every few seconds.
      setFailed((before) => {
        if (!before) queueMicrotask(() => onErrorNow.current(problem))
        return true
      })
    }
  }, [])
  const onErrorNow = useRef(onError)
  onErrorNow.current = onError

  useEffect(() => {
    if (!visible) return
    void read()
    const timer = setInterval(() => { if (document.hasFocus()) void read() }, CHECK_TIME)
    const look = (): void => void read()
    window.addEventListener('focus', look)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', look)
    }
  }, [changes, read, visible])

  /** Runs one thing at a time. Gives false if it failed, was cancelled or was decided against. */
  const run = async (text: string, network: boolean, work: () => Promise<GitState | null>, done?: string): Promise<boolean> => {
    if (busy.current) return false
    busy.current = true
    turn.current++
    setDoing({ text, network })
    onError(null)
    let worked = false
    try {
      const next = await work()
      if (!live.current) return false
      if (next) {
        setState(next)
        worked = true
        if (done) onSuccess(done)
      }
    } catch (problem) {
      if (!live.current) return false
      if (!String(problem).endsWith('Cancelled.')) onError(problem)
    } finally {
      busy.current = false
      if (live.current) {
        setDoing(null)
        onChange()
        // Part of it may have worked, such as learning about newer commits.
        if (!worked) void read()
      }
    }
    return worked
  }

  const isChosen = (file: GitFile): boolean =>
    file.change !== 'conflict' && (picked[file.path] ?? (file.tracked || !state?.hasCommits))

  if (!state) return <section className="git" hidden={!visible} aria-label="Git">{!failed && <p className="empty loading">Reading changes <LoaderCircle className="spin" size={14} aria-hidden /></p>}</section>

  const service = state.remote ? serviceName(state.remote) : 'GitHub'
  const chosen = state.files.filter(isChosen).map((file) => file.path)
  const push = (): Promise<boolean> => run('Pushing', true, () => window.embed.gitPush(), `Pushed to ${service}`)
  const commit = async (andPush: boolean): Promise<void> => {
    if (busy.current) return
    try {
      // Commits what is on the disk, so save first.
      const saved = await onSettle()
      if (!saved) return
      if (saved.length) {
        // A file saved just now belongs in this commit too, unless its checkbox was cleared.
        const { files } = await window.embed.gitState()
        for (const { path } of files) if (saved.includes(path) && !chosen.includes(path) && picked[path] !== false) chosen.push(path)
      }
    } catch (problem) {
      return onError(problem)
    }
    if (!(await run('Committing', false, () => window.embed.gitCommit(message, chosen), andPush ? undefined : 'Committed'))) return
    setMessage('')
    setPicked({})
    if (andPush) await push()
  }
  const pull = async (): Promise<void> => {
    await run('Pulling', true, async () => {
      if (!(await onSettle())) return null
      const { git, sketch } = await window.embed.gitPull()
      if (live.current) await onPulled(sketch)
      return git
    }, `You have the latest from ${service}`)
  }
  const setRemote = async (address: string): Promise<void> => {
    if (await run('Saving the address', false, () => window.embed.gitRemote(address), 'Address saved')) setEditing(false)
  }

  const group = (title: string, files: GitFile[]): React.JSX.Element | null => {
    if (!files.length) return null
    const count = files.filter(isChosen).length
    return (
      <section aria-label={title}>
        <h2>
          <label>
            <input
              type="checkbox" aria-label={`All ${title.toLowerCase()}`} checked={count === files.length}
              ref={(box) => { if (box) box.indeterminate = count > 0 && count < files.length }}
              onChange={() => setPicked({ ...picked, ...Object.fromEntries(files.map((file) => [file.path, count < files.length])) })}
            />
            {title} <span>{files.length}</span>
          </label>
        </h2>
        <ul>
          {files.map((file) => {
            const at = file.path.lastIndexOf('/')
            const [mark, meaning] = file.tracked ? MARKS[file.change] : ['U', 'New, not in Git yet']
            return (
              <li key={file.path} data-change={file.change} data-active={file.path === active}>
                <input
                  type="checkbox" aria-label={`Commit ${file.path}`} checked={isChosen(file)} disabled={file.change === 'conflict'}
                  onChange={(event) => setPicked({ ...picked, [file.path]: event.target.checked })}
                />
                <button title={file.path} disabled={file.change === 'deleted'} onClick={() => onOpen(file.path)}>
                  <span>{file.path.slice(at + 1)}</span>
                  {at > 0 && <small>{file.path.slice(0, at)}</small>}
                </button>
                <b title={meaning} aria-label={meaning}>{mark}</b>
              </li>
            )
          })}
        </ul>
      </section>
    )
  }

  const working = doing !== null
  const ready = Boolean(chosen.length && message.trim() && !working && state.branch && !state.merging)
  return (
    <section className="git" hidden={!visible} aria-label="Git">
      {state.status === 'missing' && (
        <p className="empty">{window.embed.platform === 'darwin'
          ? 'This Mac doesn\'t have Git yet. Open the Terminal below, run "xcode-select --install" and follow the steps.'
          : 'This computer doesn\'t have Git yet. Install it from git-scm.com, then start this app again.'}</p>
      )}
      {state.status === 'none' && (
        <>
          <p className="empty">This folder doesn't use Git yet. Git keeps a history of your changes and can send them to GitHub.</p>
          <p className="folder-path">{state.folder}</p>
          <AddressForm
            busy={working} action="Set up Git" optional
            note="Create an empty repository on github.com and paste its address here. You can also add it later."
            onSend={(address) => void run('Setting up', false, () => window.embed.gitSetUp(address), 'Git is ready')}
          />
        </>
      )}
      {state.status === 'ready' && (
        <>
          <header>
            <GitBranch size={15} aria-hidden />
            <strong title={state.branch ?? undefined}>{state.branch ?? 'No branch'}</strong>
            <button
              className="icon" disabled={working} title={state.remote ? `Check ${service} for new commits` : 'Read the changes again'} aria-label="Refresh"
              onClick={() => void (state.remote && state.branch ? run(`Checking ${service}`, true, () => window.embed.gitFetch()) : read())}
            >
              <RefreshCw size={14} />
            </button>
          </header>
          {state.remote && !editing && (
            <p className="address">
              <span title={state.remote}>{state.remote.replace(/^[a-z+]+:\/\/|\.git$/gi, '')}</span>
              <button className="icon" title="Change the address" aria-label="Change the address" onClick={() => setEditing(true)}><Pencil size={13} /></button>
            </p>
          )}
          {(editing || (!state.remote && state.hasCommits)) && (
            <AddressForm
              busy={working} action="Save" start={state.remote ?? ''} note="Paste the address of an empty repository on github.com."
              onSend={(address) => void setRemote(address)} {...(editing ? { onCancel: () => setEditing(false) } : {})}
            />
          )}
          {state.partOf && <p className="empty">Part of the repository in {state.partOf}. Only this sketch's files are listed, but a push sends all its commits.</p>}
          {state.merging && <p className="empty">A merge isn't finished. Finish it in the Terminal, then commit here.</p>}
          {!state.branch && <p className="empty">No branch is checked out. Switch to one in the Terminal to commit.</p>}
          {state.remote && state.branch && (state.ahead > 0 || state.behind > 0) && (
            <div className="sync">
              {state.behind > 0 && <button className="small" disabled={working} title={`Get ${commits(state.behind)} from ${service}`} onClick={() => void pull()}><ArrowDown size={13} aria-hidden /> Pull {state.behind}</button>}
              {state.ahead > 0 && <button className="small" disabled={working} title={`Send ${commits(state.ahead)} to ${service}`} onClick={() => void push()}><ArrowUp size={13} aria-hidden /> Push {state.ahead}</button>}
            </div>
          )}
          <div className="changes">
            {group('Changes', state.files.filter((file) => file.tracked))}
            {group('Untracked', state.files.filter((file) => !file.tracked))}
            {!state.files.length && <p className="empty">No changes to commit.</p>}
            {state.more > 0 && <p className="empty">And {state.more} more. Add folders that don't belong in Git to the .gitignore file.</p>}
          </div>
        </>
      )}
      {doing && (
        <p className="doing" role="status">
          <LoaderCircle className="spin" size={14} aria-hidden /> {doing.text}…
          {doing.network && <button className="small" onClick={() => window.embed.gitCancel()}>Cancel</button>}
        </p>
      )}
      {state.status === 'ready' && state.files.length > 0 && (state.hasAuthor ? (
        <form className="commit" onSubmit={(event) => { event.preventDefault(); void commit(false) }}>
          <textarea
            value={message} placeholder="What did you change?" aria-label="Commit message"
            onChange={(event) => setMessage(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && ready) void commit(false) }}
          />
          <div>
            <button className="small main" disabled={!ready}>Commit</button>
            {state.remote && <button className="small" type="button" disabled={!ready} onClick={() => void commit(true)}>Commit and Push</button>}
          </div>
        </form>
      ) : (
        <AuthorForm busy={working} onSend={(name, email) => void run('Saving', false, () => window.embed.gitAuthor(name, email), 'Name and email saved')} />
      ))}
    </section>
  )
}
