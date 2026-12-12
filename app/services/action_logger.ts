import { appendFile, mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { redactSensitiveText } from '#services/redaction'

export interface ActionLogEntry {
  ts: string
  direction: 'CLI' | 'OUT' | 'IN' | 'BROWSER' | 'SYS'
  event: string
  runId?: string
  stepId?: string
  detail: unknown
}

/**
 * Persists structured action and protocol logs to `qa-worker/logs/` so every
 * `/run`, `/explore`, WS frame, and Playwright execution can be inspected.
 */
export class ActionLoggerService {
  readonly logsDir: string
  readonly textLogPath: string
  readonly jsonlLogPath: string
  private writeChain: Promise<void> = Promise.resolve()

  constructor(logsDir?: string) {
    this.logsDir = logsDir ?? path.resolve(process.cwd(), 'logs')
    this.textLogPath = path.join(this.logsDir, 'qa-worker.log')
    this.jsonlLogPath = path.join(this.logsDir, 'actions.jsonl')
  }

  record(entry: Omit<ActionLogEntry, 'ts'>): void {
    const full: ActionLogEntry = {
      ts: new Date().toISOString(),
      ...entry,
      detail: this.sanitizeDetail(entry.detail),
    }

    const line = `[${full.ts}] [${full.direction}]${full.runId ? ` [${full.runId}]` : ''}${full.stepId ? ` [${full.stepId}]` : ''} ${full.event}: ${this.formatDetail(full.detail)}\n`
    const jsonLine = `${JSON.stringify(full)}\n`

    this.writeChain = this.writeChain
      .then(async () => {
        await mkdir(this.logsDir, { recursive: true })
        await appendFile(this.textLogPath, line, 'utf8')
        await appendFile(this.jsonlLogPath, jsonLine, 'utf8')
      })
      .catch(() => {
        // Logging must never crash QA execution
      })
  }

  async flush(): Promise<void> {
    await this.writeChain
  }

  async tail(lines = 30): Promise<string[]> {
    await this.flush()
    try {
      const content = await readFile(this.textLogPath, 'utf8')
      const allLines = content.trimEnd().split('\n')
      return allLines.slice(-Math.max(1, lines))
    } catch {
      return []
    }
  }

  private sanitizeDetail(detail: unknown): unknown {
    if (typeof detail === 'string') {
      return redactSensitiveText(detail)
    }
    if (!detail || typeof detail !== 'object') {
      return detail
    }
    if (Array.isArray(detail)) {
      return detail.map((item) => this.sanitizeDetail(item))
    }

    const copy: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(detail)) {
      if (key === 'screenshotB64' && typeof val === 'string') {
        copy[key] = `[screenshot:${Math.round((val.length * 3) / 4 / 1024)}KB]`
      } else if (key === 'a11yTree' && typeof val === 'string') {
        copy[key] = `[a11yTree:${val.length}chars]`
      } else if (key === 'elements' && Array.isArray(val)) {
        copy[key] = `[elements:${val.length}]`
      } else {
        copy[key] = this.sanitizeDetail(val)
      }
    }
    return copy
  }

  private formatDetail(detail: unknown): string {
    if (typeof detail === 'string') {
      return detail
    }
    try {
      return JSON.stringify(detail)
    } catch {
      return String(detail)
    }
  }
}
