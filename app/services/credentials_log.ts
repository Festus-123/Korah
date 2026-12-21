import fs from 'node:fs'
import path from 'node:path'

/**
 * Appends test accounts to the private credentials file with a platform tag.
 * Mobile accounts live in their own "[MOBILE]" section so they never mix with the
 * web accounts. The password is written to the (private) file only; nothing in this
 * module returns or logs it.
 */

export const MOBILE_SECTION = '## Mobile accounts [MOBILE]'
export const MAX_MOBILE_ACCOUNTS = 5

const TABLE_HEADER = [
  '| # | Email | Password | App | Status | Date | Notes |',
  '|---|-------|----------|-----|--------|------|-------|',
]

export interface AccountEntry {
  email: string
  password: string
  /** App package under test, e.g. com.example.app */
  app: string
  /** created | verified | password-change | blocked | ... (free text, short) */
  status: string
  note?: string
  /** YYYY-MM-DD; defaults to today. */
  date?: string
}

export interface AddResult {
  ok: boolean
  action?: 'added' | 'updated'
  slot?: number
  error?: string
}

function clean(value: string, max = 120): string {
  return value
    .replaceAll(/[\r\n|]+/g, ' ')
    .replaceAll(/\s{2,}/g, ' ')
    .trim()
    .slice(0, max)
}

export function nextMobileEmail(existing: string[]): { email: string; password: string } {
  let n = 1
  const used = new Set(existing.map((e) => e.toLowerCase()))
  while (used.has(`mtester${String(n).padStart(3, '0')}@mailinator.com`)) n += 1
  const id = String(n).padStart(3, '0')
  return { email: `mtester${id}@mailinator.com`, password: `MTester${id}!` }
}

interface Parsed {
  lines: string[]
  start: number
  headerEnd: number
  rows: { index: number; cells: string[] }[]
  endOfTable: number
}

function parse(content: string): Parsed | null {
  const lines = content.split(/\r?\n/)
  const start = lines.findIndex((l) => l.trim() === MOBILE_SECTION)
  if (start === -1) return null
  let headerEnd = start
  const rows: Parsed['rows'] = []
  let endOfTable = start
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (/^##\s/.test(line) && !/^###/.test(line)) break
    if (!line.trim().startsWith('|')) {
      if (rows.length > 0 || headerEnd > start) {
        if (line.trim() === '') continue
        if (!line.trim().startsWith('|')) break
      }
      continue
    }
    endOfTable = i
    if (/^\|\s*#\s*\|/.test(line) || /^\|[-\s|]+\|?$/.test(line)) {
      headerEnd = i
      continue
    }
    rows.push({
      index: i,
      cells: line
        .split('|')
        .slice(1, -1)
        .map((c) => c.trim()),
    })
  }
  return { lines, start, headerEnd, rows, endOfTable }
}

/** Pure: returns the new file content, or an error. Exported for tests. */
export function addMobileAccount(
  content: string,
  entry: AccountEntry,
  today = new Date().toISOString().slice(0, 10)
):
  | { ok: true; content: string; action: 'added' | 'updated'; slot: number }
  | { ok: false; error: string } {
  const email = clean(entry.email, 100).toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: 'Invalid email.' }
  if (!entry.password) return { ok: false, error: 'Password is required.' }
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const date = clean(entry.date ?? today, 10)
  const password = clean(entry.password, 80)
  const cells = (slot: number) =>
    `| ${slot} | ${email} | ${password} | ${clean(entry.app, 80)} | ${clean(entry.status, 60)} | ${date} | ${clean(entry.note ?? '', 160)} |`

  let text = content
  if (!parse(text)) {
    const intro = [
      '',
      MOBILE_SECTION,
      '',
      `Accounts created while testing a phone app. Maximum ${MAX_MOBILE_ACCOUNTS}.`,
      'Pattern: mtesterNNN@mailinator.com / MTesterNNN! (separate from the web testerNNN accounts).',
      '',
      ...TABLE_HEADER,
      '',
    ].join(eol)
    text = text.replace(/\s*$/, '') + eol + intro
  }
  const p = parse(text)!
  const existing = p.rows.find((r) => r.cells[1]?.toLowerCase() === email)
  const lines = [...p.lines]
  let action: 'added' | 'updated'
  let slot: number
  if (existing) {
    slot = Number(existing.cells[0]) || p.rows.indexOf(existing) + 1
    lines[existing.index] = cells(slot)
    action = 'updated'
  } else {
    if (p.rows.length >= MAX_MOBILE_ACCOUNTS) {
      return {
        ok: false,
        error: `Mobile account limit (${MAX_MOBILE_ACCOUNTS}) reached. Reuse an existing account or ask the user.`,
      }
    }
    slot = p.rows.length + 1
    lines.splice(Math.max(p.endOfTable, p.headerEnd) + 1, 0, cells(slot))
    action = 'added'
  }
  const log = [
    '',
    `### ${date} - [MOBILE] ${action === 'added' ? 'Account created' : 'Account updated'}: ${email}`,
    `- App: ${clean(entry.app, 80)}`,
    `- Status: ${clean(entry.status, 60)}`,
    `- Password: ${password}`,
    ...(entry.note ? [`- Note: ${clean(entry.note, 200)}`] : []),
    '',
  ]
  return {
    ok: true,
    content: lines.join(eol).replace(/\s*$/, '') + eol + log.join(eol),
    action,
    slot,
  }
}

export class CredentialsLog {
  constructor(private readonly filePath: string) {}

  get file(): string {
    return this.filePath
  }

  /** Mobile emails already registered (no passwords). */
  list(): { emails: string[]; count: number } {
    const content = this.read()
    const p = parse(content)
    const emails = p ? p.rows.map((r) => r.cells[1] ?? '').filter(Boolean) : []
    return { emails, count: emails.length }
  }

  suggest(): { email: string; password: string } {
    return nextMobileEmail(this.list().emails)
  }

  add(entry: AccountEntry): AddResult {
    const result = addMobileAccount(this.read(), entry)
    if (!result.ok) return { ok: false, error: result.error }
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    fs.writeFileSync(this.filePath, result.content, 'utf8')
    return { ok: true, action: result.action, slot: result.slot }
  }

  private read(): string {
    try {
      return fs.readFileSync(this.filePath, 'utf8')
    } catch {
      return '# QA credentials log\n\nKEEP PRIVATE. Never paste these values into the Google Sheet, evidence images, chat or logs.\n'
    }
  }
}
