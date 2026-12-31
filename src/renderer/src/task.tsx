import { useCallback, useEffect, useRef, useState } from 'react'
import type { ToolProgress } from '../../shared/api'

export interface Task {
  label: string
  cancellable: boolean
}

/** Runs one change at a time for a panel, tracking its progress. Resolves to false if it failed.
 * `done` is announced on success. onError receives null when a new change starts, to clear the last error. */
export function useTask<T>(onChange: (state: T) => void, onError: (error: unknown) => void, onSuccess: (text: string) => void) {
  const [task, setTask] = useState<Task | null>(null)
  const [progress, setProgress] = useState<ToolProgress | null>(null)
  const running = useRef(false)
  const handlers = useRef({ onChange, onError, onSuccess })
  handlers.current = { onChange, onError, onSuccess }

  useEffect(() => window.embed.onToolProgress((next) => running.current && setProgress(next)), [])

  const run = useCallback(async (label: string, work: () => Promise<T | null>, done?: string, cancellable = false): Promise<boolean> => {
    if (running.current) return false
    running.current = true
    setTask({ label, cancellable })
    setProgress(null)
    handlers.current.onError(null)
    try {
      const next = await work()
      if (next) {
        handlers.current.onChange(next)
        if (done) handlers.current.onSuccess(done)
      }
      return true
    } catch (error) {
      // Cancelling is a choice, not a failure.
      if (!String(error).endsWith('Cancelled.')) handlers.current.onError(error)
      return false
    } finally {
      running.current = false
      setTask(null)
    }
  }, [])

  return { task, progress, run }
}

export function TaskStatus({ task, progress }: { task: Task | null; progress: ToolProgress | null }): React.JSX.Element | null {
  if (!task) return null
  return (
    <div className="task" role="status">
      <span>{task.label}…</span>
      {progress && <small>{progress.text}{progress.percent !== null && ` ${progress.percent}%`}</small>}
      {task.cancellable && (
        <>
          <progress max={100} value={progress?.percent ?? undefined} aria-label="Download progress" />
          <button className="small" onClick={() => window.embed.cancelToolChange()}>Cancel</button>
        </>
      )}
    </div>
  )
}

export const sizeText = (bytes: number): string =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB`
  : bytes >= 1e6 ? `${Math.round(bytes / 1e6)} MB`
  : `${Math.max(1, Math.round(bytes / 1e3))} KB`
