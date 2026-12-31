import { useEffect, useRef } from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal as Screen, type ITheme } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { syntax } from './syntax'

const lightMode = window.matchMedia('(prefers-color-scheme: light)')

/** The console's own colors, and the syntax colors for what programs color. */
function theme(): ITheme {
  const light = lightMode.matches
  const colors = syntax[light ? 'light' : 'dark']
  const red = light ? '#bf2c28' : '#ff8b8b'
  return {
    background: colors.background, foreground: colors.text, cursor: colors.text, cursorAccent: colors.background,
    selectionBackground: light ? '#424ef133' : '#424ef166',
    black: light ? '#1b1c1f' : '#55585e', red, green: colors.string, yellow: colors.number, blue: colors.function,
    magenta: colors.keyword, cyan: colors.type, white: light ? '#62656c' : '#d3d6d8',
    brightBlack: colors.comment, brightRed: red, brightGreen: colors.string, brightYellow: colors.number, brightBlue: colors.function,
    brightMagenta: colors.keyword, brightCyan: colors.type, brightWhite: colors.text
  }
}

interface Props {
  /** Hidden instead of removed while another tab is open, so nothing is lost. */
  hidden: boolean
  /** Gives everything in the terminal as text. */
  text: React.RefObject<(() => string) | null>
  /** Starts a new shell. */
  restart: React.RefObject<(() => void) | null>
  onError: (problem: unknown) => void
}

export function Terminal({ hidden, text, restart, onError }: Props): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const screen = useRef<Screen | null>(null)
  const report = useRef(onError)
  report.current = onError

  useEffect(() => {
    const terminal = new Screen({
      fontFamily: "'Fira Code', monospace", fontSize: 12, lineHeight: 1.3, cursorBlink: true, scrollback: 5000, theme: theme()
    })
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    terminal.open(host.current!)
    terminal.textarea?.setAttribute('aria-label', 'Terminal input')
    screen.current = terminal

    let live = true
    let ended = false
    const resize = (): void => {
      // It has no size while it is hidden.
      if (host.current?.offsetWidth) fit.fit()
    }
    const start = (): void => {
      ended = false
      resize()
      window.embed.openTerminal(terminal.cols, terminal.rows).then((before) => { if (live && before) terminal.write(before) }, (problem) => report.current(problem))
    }
    const stops = [
      window.embed.onTerminalText((data) => terminal.write(data)),
      window.embed.onTerminalEnd(() => {
        ended = true
        terminal.write('\r\n\x1b[90mThe terminal has ended. Press Enter to start a new one.\x1b[0m\r\n')
      })
    ]
    terminal.onData((data) => {
      if (!ended) window.embed.writeTerminal(data)
      else if (data === '\r') {
        terminal.reset()
        start()
      }
    })
    terminal.onResize(({ cols, rows }) => window.embed.resizeTerminal(cols, rows))
    text.current = () => {
      const { active } = terminal.buffer
      const lines = Array.from({ length: active.length }, (_, index) => {
        const line = active.getLine(index)!
        const next = active.getLine(index + 1)
        // A long line continues on the next row.
        return line.translateToString(!next?.isWrapped) + (next?.isWrapped ? '' : '\n')
      })
      return lines.join('').trimEnd()
    }
    restart.current = () => {
      void window.embed.closeTerminal().then(() => {
        terminal.reset()
        start()
        terminal.focus()
      }, (problem) => report.current(problem))
    }
    const recolor = (): void => { terminal.options.theme = theme() }
    lightMode.addEventListener('change', recolor)
    const observer = new ResizeObserver(resize)
    observer.observe(host.current!)
    // Letters are measured once, so the font has to be there first.
    void document.fonts.load("12px 'Fira Code'").catch(() => {}).then(() => { if (live) start() })
    return () => {
      live = false
      observer.disconnect()
      lightMode.removeEventListener('change', recolor)
      stops.forEach((stop) => stop())
      text.current = null
      restart.current = null
      terminal.dispose()
    }
  }, [restart, text])

  useEffect(() => { if (!hidden) screen.current?.focus() }, [hidden])

  return <div className="shell" hidden={hidden}><div ref={host} /></div>
}
