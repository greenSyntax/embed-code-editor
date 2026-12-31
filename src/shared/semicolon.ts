/** Matches "expected ';' before …" and "expected ';' after …", as gcc and clang word it. */
const MISSING = /^expected (?:['‘],['’] or )?['‘];['’]/i

/**
 * Compilers notice a missing semicolon only at the next word, which is often on the next line.
 * Finds the line that needs it instead. Lines and columns start at 1.
 */
export function placeSemicolon<T extends { line: number; column: number; message: string }>(
  problem: T, text: string
): T & { endColumn?: number } {
  if (!MISSING.test(problem.message)) return problem
  const lines = text.split('\n')
  const before = [...lines.slice(0, problem.line - 1), (lines[problem.line - 1] ?? '').slice(0, problem.column - 1)].join('\n')
  // Blank out comments, but not those that only look like one inside quotes. Every position stays the same.
  const code = before.replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g, (part) =>
    part.startsWith('/') ? part.replace(/[^\n]/g, ' ') : part
  ).trimEnd()
  if (!code) return problem
  const line = code.split('\n')
  const last = line.at(-1)!
  return { ...problem, line: line.length, column: last.search(/\S/) + 1, endColumn: last.length + 1 }
}
