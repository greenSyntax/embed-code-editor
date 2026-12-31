import { useEffect, useMemo, useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import type { Board } from '../../shared/api'
import { BoardArt, MARGIN } from './BoardArt'
import { drawingOf, kindOf, KINDS, type BoardDrawing, type Kind } from './boardPins'
import { isPython, isSource, type editor } from './monaco'
import { pinUses, type PinUse, type Source } from './pinUses'
import { pythonPinUses } from './pythonPins'

const TYPING_PAUSE = 300

/** What to call a pin: its variable, or else what the code does with it. */
const nameOf = (use: PinUse): string => use.names.join(', ') || use.roles.join(', ') || 'Used'

interface Props {
  board: Board | null
  python: boolean
  files: string[]
  code: editor.IStandaloneCodeEditor | null
  /** The text of a file, with unsaved changes if it is open. */
  read: (path: string) => Promise<string>
  onOpen: (use: PinUse) => void
}

/** What to watch out for with a pin, if anything. */
function warningFor(kind: Kind | undefined, use: PinUse): string | null {
  if (kind === 'flash') return 'The board needs this pin for its memory. Use another one.'
  if (kind === 'input' && use.roles.includes('Output')) return "This pin is input only. It can't be an output."
  // Serial is what those pins are for.
  if (kind === 'careful' && !use.names.some((name) => name.startsWith('Serial '))) return 'Used at startup or for serial. What you connect can stop the board from starting.'
  return null
}

function Side({ drawing, side, uses, onOpen }: {
  drawing: BoardDrawing; side: 'left' | 'right'; uses: Map<number, PinUse>; onOpen: (use: PinUse) => void
}): React.JSX.Element {
  return (
    <ul className={`pins ${side}`} aria-label={`Pins on the ${side}`}>
      {drawing[side].map((pin, index) => {
        const use = pin?.number != null ? uses.get(pin.number) : undefined
        return (
          <li key={index} data-used={use !== undefined}>
            {use && (
              <button title={`${nameOf(use)}\n${use.path}:${use.line}`} onClick={() => onOpen(use)}><span>{nameOf(use)}</span></button>
            )}
            {pin && <span className="pin" title={pin.number !== null && String(pin.number) !== pin.label ? `Pin ${pin.number} in code` : undefined}><i aria-hidden /><b data-kind={kindOf(drawing, pin)}>{pin.label}</b></span>}
          </li>
        )
      })}
    </ul>
  )
}

/** Draws the chosen board, and shows which variable in the sketch uses each pin. */
export function Visualization({ board, python, files, code, read, onOpen }: Props): React.JSX.Element {
  const [sources, setSources] = useState<Source[]>([])
  const drawing = drawingOf(board)

  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async (): Promise<void> => {
      // A file that can't be read is left out, so the others still show.
      const all = await Promise.all(files.filter(python ? isPython : isSource).map((path) => read(path).then((text) => ({ path, text }), () => null)))
      if (live) setSources(all.filter((source) => source !== null))
    }
    const later = (): void => {
      clearTimeout(timer)
      timer = setTimeout(() => void load(), TYPING_PAUSE)
    }
    void load()
    const listener = code?.onDidChangeModelContent(later)
    return () => {
      live = false
      clearTimeout(timer)
      listener?.dispose()
    }
  }, [code, files, python, read])

  const uses = useMemo(() => (python ? pythonPinUses(sources) : pinUses(sources, drawing ?? undefined)), [drawing, python, sources])
  const byNumber = useMemo(() => new Map(uses.map((use) => [use.number, use])), [uses])
  const pins = [...(drawing?.left ?? []), ...(drawing?.right ?? [])].filter((pin) => pin !== null)
  const labels = new Map(pins.map((pin) => [pin.number, pin.label]))
  const kinds = new Map(drawing ? pins.map((pin) => [pin.number, kindOf(drawing, pin)]) : [])
  const shown = new Set(drawing ? pins.map((pin) => kindOf(drawing, pin)) : [])

  if (!board) return <p className="empty">Choose a board to see its pins.</p>
  return (
    <div className="visualization">
      <p className="empty">{board.name}</p>
      {drawing ? (
        <>
          <figure aria-label={`Drawing of ${board.name}`} style={{ paddingTop: MARGIN[drawing.look][0], paddingBottom: MARGIN[drawing.look][1] }}>
            <BoardArt look={drawing.look} rows={Math.max(drawing.left.length, drawing.right.length)} />
            <Side drawing={drawing} side="left" uses={byNumber} onOpen={onOpen} />
            <Side drawing={drawing} side="right" uses={byNumber} onOpen={onOpen} />
          </figure>
          <ul className="legend" aria-label="Kinds of pins">
            {Object.entries(KINDS).filter(([kind]) => shown.has(kind as Kind)).map(([kind, text]) => <li key={kind}><b data-kind={kind} aria-hidden />{text}</li>)}
          </ul>
        </>
      ) : <p className="empty">There is no drawing of this board yet. These are the pins your sketch uses.</p>}
      <h2>Used in your sketch</h2>
      {!uses.length && <p className="empty">No pins found. Give one a name, such as {python ? 'led = LED(17)' : 'const int ledPin = 4;'}</p>}
      <ul className="pin-list" aria-label="Pins used in your sketch">
        {uses.map((use) => {
          const warning = warningFor(kinds.get(use.number), use)
          const missing = drawing !== null && !labels.has(use.number) && !drawing.inside[use.number]
          return (
            <li key={use.number}>
              <button onClick={() => onOpen(use)} title={`Go to ${use.path}:${use.line}`}>
                <strong>{labels.get(use.number) ?? drawing?.inside[use.number] ?? use.number}</strong>
                <span>{nameOf(use)}<small>{missing ? 'This board has no such pin' : use.names.length > 0 && use.roles.join(', ')}</small>{warning && <small className="warning"><TriangleAlert size={12} aria-hidden /> {warning}</small>}</span>
              </button>
            </li>
          )
        })}
      </ul>
      <p className="empty"><small>This comes from your code, not from the wires. {python ? 'GP17 on the board is 17 in code.' : drawing ? 'Copies of a board can have their pins in another order, so check the names printed on yours.' : ''}</small></p>
    </div>
  )
}
