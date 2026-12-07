import readline from 'node:readline'
import type { LogLevel } from '#types/protocol'

export type ParsedSlashCommand =
  | { name: 'help' }
  | { name: 'status' }
  | { name: 'tabs' }
  | { name: 'connect' }
  | { name: 'doc'; target: string }
  | { name: 'sheet'; subcommand: 'sync' }
  | { name: 'run'; target: string }
  | { name: 'explore'; goal: string; tabIndex?: number }
  | { name: 'nebula'; prompt: string }
  | { name: 'pause' }
  | { name: 'resume'; note: string }
  | { name: 'save-case' }
  | { name: 'abort' }
  | { name: 'exit' }
  | { name: 'invalid'; error: string }

const ANSI = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  magenta: '\x1b[35m',
} as const

export function tokenizeArgs(input: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let escaped = false

  for (const ch of input.trim()) {
    if (escaped) {
      current += ch
      escaped = false
      continue
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true
      continue
    }
    if (quote) {
      if (ch === quote) {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current)
        current = ''
      }
      continue
    }
    current += ch
  }

  if (current.length > 0) {
    tokens.push(current)
  }
  return tokens
}

export function parseSlashCommand(line: string): ParsedSlashCommand | null {
  const trimmed = line.trim()
  if (!trimmed) {
    return null
  }
  if (!trimmed.startsWith('/')) {
    return { name: 'invalid', error: 'Commands must start with "/". Type /help for syntax.' }
  }

  const spaceIdx = trimmed.search(/\s/)
  const cmd = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase()
  const rest = spaceIdx === -1 ? '' : trimmed.slice(spaceIdx + 1).trim()

  switch (cmd) {
    case '/help':
      return { name: 'help' }
    case '/status':
      return { name: 'status' }
    case '/tabs':
      return { name: 'tabs' }
    case '/connect':
      return { name: 'connect' }
    case '/pause':
      return { name: 'pause' }
    case '/resume':
      return { name: 'resume', note: rest }
    case '/save-case':
      return { name: 'save-case' }
    case '/abort':
      return { name: 'abort' }
    case '/exit':
    case '/quit':
      return { name: 'exit' }
    case '/doc': {
      const tokens = tokenizeArgs(rest)
      if (!tokens[0]) {
        return { name: 'invalid', error: 'Usage: /doc <file_path_or_url>' }
      }
      return { name: 'doc', target: tokens[0] }
    }
    case '/sheet': {
      const tokens = tokenizeArgs(rest)
      if (tokens[0]?.toLowerCase() !== 'sync') {
        return { name: 'invalid', error: 'Usage: /sheet sync' }
      }
      return { name: 'sheet', subcommand: 'sync' }
    }
    case '/run': {
      const tokens = tokenizeArgs(rest)
      if (!tokens[0]) {
        return { name: 'invalid', error: 'Usage: /run <test_id | all>' }
      }
      return { name: 'run', target: tokens[0] }
    }
    case '/nebula': {
      if (!rest) {
        return { name: 'invalid', error: 'Usage: /nebula <prompt_or_instruction>' }
      }
      return { name: 'nebula', prompt: rest }
    }
    case '/explore': {
      const tokens = tokenizeArgs(rest)
      if (tokens.length === 0) {
        return { name: 'invalid', error: 'Usage: /explore "<goal>" [--tab <index>]' }
      }
      let tabIndex: number | undefined
      const goalParts: string[] = []

      for (let i = 0; i < tokens.length; i++) {
        if (tokens[i] === '--tab') {
          const rawIdx = tokens[i + 1]
          const parsedIdx = rawIdx ? Number.parseInt(rawIdx, 10) : Number.NaN
          if (Number.isNaN(parsedIdx) || parsedIdx < 0) {
            return {
              name: 'invalid',
              error: 'Invalid --tab value; expected a non-negative integer.',
            }
          }
          tabIndex = parsedIdx
          i += 1
        } else {
          goalParts.push(tokens[i])
        }
      }

      const goal = goalParts.join(' ').trim()
      if (!goal) {
        return { name: 'invalid', error: 'Usage: /explore "<goal>" [--tab <index>]' }
      }
      return { name: 'explore', goal, tabIndex }
    }
    default:
      return { name: 'invalid', error: `Unknown command "${cmd}". Type /help to list commands.` }
  }
}

export const HELP_TEXT = [
  'Available QA-Worker Commands:',
  '  /help                              List all available commands',
  '  /connect                           Connect to local Chrome CDP & Nebula WS',
  '  /status                            Show Chrome CDP, Nebula WS, active tabs, and current run',
  '  /tabs                              List open Chrome tabs with index, title, and URL',
  '  /doc <file_path_or_url>            Upload or reference a PRD/spec document in Nebula',
  '  /sheet sync                        Fetch PENDING test cases from Google Sheets',
  '  /run <test_id | all>               Execute a test case ID or all queued tests',
  '  /explore "<goal>" [--tab <index>]  Start exploratory testing on active or specified tab',
  '  /nebula <prompt>                   Send a direct steering prompt to Nebula',
  '  /pause                             Pause automated execution for manual browser control',
  '  /resume [optional_note]            Resume execution and send updated DOM state to Nebula',
  '  /save-case                         Compile current exploratory trace into Test_Cases',
  '  /abort                             Abort active run, save partial trace, mark ABORTED',
  '  /exit                              Cleanly disconnect CDP & WebSocket and exit',
].join('\n')

export class CliReplService {
  private rl: readline.Interface | null = null
  private closed = false

  constructor(private readonly promptLabel = 'qa-worker> ') {}

  start(onCommand: (cmd: ParsedSlashCommand) => Promise<void> | void): Promise<void> {
    return new Promise((resolve) => {
      this.rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
        prompt: `${ANSI.cyan}${this.promptLabel}${ANSI.reset}`,
        terminal: Boolean(process.stdin.isTTY),
      })

      this.rl.prompt()

      this.rl.on('line', (line) => {
        const parsed = parseSlashCommand(line)
        if (!parsed) {
          this.rl?.prompt()
          return
        }

        void Promise.resolve(onCommand(parsed))
          .catch((error: unknown) => {
            const msg = error instanceof Error ? error.message : String(error)
            this.log('ERROR', msg)
          })
          .finally(() => {
            if (!this.closed) {
              this.rl?.prompt()
            }
          })
      })

      this.rl.on('close', () => {
        this.closed = true
        resolve()
      })
    })
  }

  log(level: LogLevel, message: string): void {
    const color =
      level === 'ERROR'
        ? ANSI.red
        : level === 'WARN'
          ? ANSI.yellow
          : level === 'AGENT'
            ? ANSI.magenta
            : ANSI.green

    const timestamp = new Date().toISOString().slice(11, 19)
    const formatted = `${ANSI.dim}[${timestamp}]${ANSI.reset} ${color}[${level}]${ANSI.reset} ${message}`

    if (this.rl && !this.closed && process.stdout.isTTY) {
      readline.clearLine(process.stdout, 0)
      readline.cursorTo(process.stdout, 0)
      process.stdout.write(`${formatted}\n`)
      this.rl.prompt(true)
      return
    }
    process.stdout.write(`${formatted}\n`)
  }

  printPlain(text: string): void {
    if (this.rl && !this.closed && process.stdout.isTTY) {
      readline.clearLine(process.stdout, 0)
      readline.cursorTo(process.stdout, 0)
      process.stdout.write(`${text}\n`)
      this.rl.prompt(true)
      return
    }
    process.stdout.write(`${text}\n`)
  }

  close(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.rl?.close()
  }
}
