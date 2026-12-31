import { useEffect, useLayoutEffect, useRef, useState } from 'react'

type Side = 'bottom' | 'right'

// Smallest console, and the space always left for the code, in pixels.
const LIMITS = { right: { min: 320, code: 240 }, bottom: { min: 120, code: 140 } }
const STEP = 24

const saved = (side: Side): number | null => Number(localStorage.getItem(`console-size-${side}`)) || null

/** The last move can be missing on a busy computer, so where the button is let go counts too, unless it was only a click. */
const moved = (from: { x: number; y: number }, { clientX, clientY }: React.PointerEvent): boolean =>
  from.x !== clientX || from.y !== clientY

/** The console's draggable edge. Arrow keys also work, and a double-click restores the usual size. */
export function Resizer({ side }: { side: Side }): React.JSX.Element {
  const handle = useRef<HTMLDivElement>(null)
  // Width and height are remembered separately.
  const [sizes, setSizes] = useState({ right: saved('right'), bottom: saved('bottom') })
  const [dragging, setDragging] = useState(false)
  const start = useRef({ x: 0, y: 0 })
  const size = sizes[side]

  useEffect(() => {
    const work = handle.current!.parentElement!
    if (size) work.style.setProperty('--console-size', `${size}px`)
    else work.style.removeProperty('--console-size')
  }, [size])

  const resize = (wanted: number | null): void => {
    const work = handle.current!.parentElement!.getBoundingClientRect()
    const { min, code } = LIMITS[side]
    const max = (side === 'right' ? work.width : work.height) - code
    const next = wanted === null ? null : Math.round(Math.max(min, Math.min(wanted, max)))
    setSizes((all) => ({ ...all, [side]: next }))
    if (next) localStorage.setItem(`console-size-${side}`, String(next))
    else localStorage.removeItem(`console-size-${side}`)
  }

  const follow = (event: React.PointerEvent): void => {
    const work = handle.current!.parentElement!.getBoundingClientRect()
    resize(side === 'right' ? work.right - event.clientX : work.bottom - event.clientY)
  }

  return (
    <div
      ref={handle}
      className="resizer"
      role="separator"
      tabIndex={0}
      aria-label="Resize console"
      aria-orientation={side === 'right' ? 'vertical' : 'horizontal'}
      title="Drag to resize. Double-click to reset."
      data-dragging={dragging}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        start.current = { x: event.clientX, y: event.clientY }
        setDragging(true)
      }}
      onPointerMove={(event) => { if (dragging) follow(event) }}
      onPointerUp={(event) => { if (dragging && moved(start.current, event)) follow(event) }}
      onLostPointerCapture={() => setDragging(false)}
      onDoubleClick={() => resize(null)}
      onKeyDown={(event) => {
        const [grow, shrink] = side === 'right' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown']
        if (event.key !== grow && event.key !== shrink) return
        event.preventDefault()
        const box = event.currentTarget.nextElementSibling!.getBoundingClientRect()
        resize((side === 'right' ? box.width : box.height) + (event.key === grow ? STEP : -STEP))
      }}
    />
  )
}

/** Smallest left pane, by what it shows. The drawing of a board needs more room than a list. */
const PANE_MIN = { list: 200, pins: 320 }
/** Space always left for the code and its toolbar. The same as in styles.css. */
const MAIN_MIN = 420
const paneKey = (kind: keyof typeof PANE_MIN): string => (kind === 'pins' ? 'pane-size-pins' : 'pane-size')

/** The edge between the left pane and the code. Works like the console's edge. */
export function PaneResizer({ kind }: { kind: keyof typeof PANE_MIN }): React.JSX.Element {
  const handle = useRef<HTMLDivElement>(null)
  const [sizes, setSizes] = useState(() => ({
    list: Number(localStorage.getItem(paneKey('list'))) || null,
    pins: Number(localStorage.getItem(paneKey('pins'))) || null
  }))
  const [dragging, setDragging] = useState(false)
  const start = useRef({ x: 0, y: 0 })
  const size = sizes[kind]

  // Before the first paint, so the pane doesn't jump when the view changes.
  useLayoutEffect(() => {
    const app = handle.current!.parentElement!
    if (size) app.style.setProperty('--pane-size', `${size}px`)
    return () => { app.style.removeProperty('--pane-size') }
  }, [size])

  const pane = (): DOMRect => handle.current!.parentElement!.querySelector('.sidebar')!.getBoundingClientRect()
  const resize = (wanted: number | null): void => {
    // With the console on the right, both it and the code need room.
    const beside = handle.current!.parentElement!.querySelector('.work[data-console="right"]')
    const main = beside ? LIMITS.right.min + LIMITS.right.code : MAIN_MIN
    const max = window.innerWidth - pane().left - main
    const next = wanted === null ? null : Math.round(Math.max(PANE_MIN[kind], Math.min(wanted, max)))
    setSizes((all) => ({ ...all, [kind]: next }))
    if (next) localStorage.setItem(paneKey(kind), String(next))
    else localStorage.removeItem(paneKey(kind))
  }

  return (
    <div
      ref={handle}
      className="resizer pane-resizer"
      role="separator"
      tabIndex={0}
      aria-label="Resize left pane"
      aria-orientation="vertical"
      title="Drag to resize. Double-click to reset."
      data-dragging={dragging}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        start.current = { x: event.clientX, y: event.clientY }
        setDragging(true)
      }}
      onPointerMove={(event) => { if (dragging) resize(event.clientX - pane().left) }}
      onPointerUp={(event) => { if (dragging && moved(start.current, event)) resize(event.clientX - pane().left) }}
      onLostPointerCapture={() => setDragging(false)}
      onDoubleClick={() => resize(null)}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        resize(pane().width + (event.key === 'ArrowRight' ? STEP : -STEP))
      }}
    />
  )
}
