import type { BoardDrawing } from './boardPins'

export const BOARD_WIDTH = 148
/** Space above and below the pins, for sockets and the antenna. */
export const MARGIN = { uno: [46, 12], nano: [16, 10], esp: [40, 18], pico: [16, 10], pi: [16, 22] } as const

const METAL = '#c3c7ce'
const DARK = '#1b1d21'

/** The board without its pins. Its colors are the same in both themes, as on a real one. */
export function BoardArt({ look, rows }: { look: BoardDrawing['look']; rows: number }): React.JSX.Element {
  const [top, bottom] = MARGIN[look]
  const height = top + rows * 22 + bottom
  const middle = BOARD_WIDTH / 2
  return (
    <svg className="board" width={BOARD_WIDTH} height={height + 8} viewBox={`0 -4 ${BOARD_WIDTH} ${height + 8}`} aria-hidden>
      <rect width={BOARD_WIDTH} height={height} rx={8} fill={{ uno: '#14638a', nano: '#14638a', esp: '#1b2745', pico: '#1d6b3c', pi: '#1d6b3c' }[look]} />
      {look === 'uno' && (
        <>
          <rect x={14} y={-4} width={26} height={38} rx={2} fill={DARK} />
          <rect x={72} y={-4} width={34} height={38} rx={2} fill={METAL} />
          <rect x={118} y={8} width={20} height={20} rx={2} fill={METAL} />
          <circle cx={128} cy={18} r={6} fill="#a8322f" />
          <rect x={middle - 9} y={top + 150} width={18} height={150} rx={2} fill={DARK} />
          <text x={middle} y={top + 122} fill="#ffffff" fontSize={13} fontWeight={700} textAnchor="middle">UNO</text>
        </>
      )}
      {look === 'pi' && (
        <>
          {/* The two rows of pins stand side by side, each next to its names. */}
          <rect x={middle - 11} y={top + 2} width={22} height={rows * 22 - 4} rx={2} fill={DARK} />
          {Array.from({ length: rows }, (_, index) => [-5, 5].map((side) => (
            <rect key={`${index}${side}`} x={middle + side - 2.5} y={top + index * 22 + 8.5} width={5} height={5} fill="#f0b45a" />
          )))}
          {[-34, 10].map((side) => <rect key={side} x={middle + side} y={height - 14} width={24} height={18} rx={2} fill={METAL} />)}
        </>
      )}
      {look === 'nano' && <rect x={middle - 14} y={-4} width={28} height={20} rx={2} fill={METAL} />}
      {look === 'pico' && <rect x={middle - 12} y={-4} width={24} height={16} rx={2} fill={METAL} />}
      {(look === 'nano' || look === 'pico') && <rect x={middle - 11} y={height / 2 - 11} width={22} height={22} rx={2} fill={DARK} />}
      {look === 'esp' && (
        <>
          <path d={`M${middle - 34} 32V10h14v14h12V10h12v14h12V10h12v14h8`} fill="none" stroke="#f0962e" strokeWidth={3} />
          <rect x={middle - 17} y={top} width={34} height={118} rx={3} fill={METAL} />
          <rect x={middle - 9} y={top + 176} width={18} height={18} rx={2} fill={DARK} />
          <rect x={middle - 14} y={height - 16} width={28} height={20} rx={3} fill={METAL} />
          {[-34, 34].map((side) => <circle key={side} cx={middle + side} cy={height - 9} r={5} fill={METAL} />)}
        </>
      )}
    </svg>
  )
}
