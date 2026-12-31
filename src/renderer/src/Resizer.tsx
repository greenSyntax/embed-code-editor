import { useEffect, useRef, useState } from 'react'

type Side = 'bottom' | 'right'

// Smallest console, and the space always left for the code, in pixels.
const LIMITS = { right: { min: 320, code: 240 }, bottom: { min: 120, code: 140 } }
const STEP = 24

const saved = (side: Side): number | null => Number(localStorage.getItem(`console-size-${side}`)) || null

/** The console's draggable edge. Arrow keys also work, and a double-click restores the usual size. */
export function Resizer({ side }: { side: Side }): React.JSX.Element {
  const handle = useRef<HTMLDivElement>(null)
  // Width and height are remembered separately.
  const [sizes, setSizes] = useState({ right: saved('right'), bottom: saved('bottom') })
  const [dragging, setDragging] = useState(false)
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
        setDragging(true)
      }}
      onPointerMove={(event) => {
        if (!dragging) return
        const work = event.currentTarget.parentElement!.getBoundingClientRect()
        resize(side === 'right' ? work.right - event.clientX : work.bottom - event.clientY)
      }}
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
