import { useEffect } from 'react'
import { CircleAlert, Info, X } from 'lucide-react'

export interface Toast {
  id: number
  kind: 'success' | 'error'
  text: string
}

const SUCCESS_TIME = 4000

function Message({ toast, onDismiss }: { toast: Toast; onDismiss: (id: number) => void }): React.JSX.Element {
  const { id, kind, text } = toast
  // Errors stay until dismissed, so they can't be missed.
  useEffect(() => {
    if (kind === 'error') return
    const timer = setTimeout(() => onDismiss(id), SUCCESS_TIME)
    return () => clearTimeout(timer)
  }, [id, kind, onDismiss])
  const Icon = kind === 'error' ? CircleAlert : Info
  return (
    <div className={`toast ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      <Icon size={18} aria-hidden />
      <span>{text}</span>
      <button className="icon" aria-label="Dismiss" onClick={() => onDismiss(id)}><X size={14} /></button>
    </div>
  )
}

export function Toasts({ items, onDismiss }: { items: Toast[]; onDismiss: (id: number) => void }): React.JSX.Element {
  return <div className="toasts">{items.map((toast) => <Message key={toast.id} toast={toast} onDismiss={onDismiss} />)}</div>
}
