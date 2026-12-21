import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright'

/**
 * Mailinator helper for mobile runs.
 *
 * A phone test often needs a verification code or magic link that was emailed to a
 * `*@mailinator.com` address. This helper keeps ONE dedicated Chrome tab on the public
 * Mailinator inbox page, waits for new mail and returns the code / links, so the phone
 * run does not have to leave the app. Chrome is attached through CDP (and launched
 * detached if it is not running). Only public Mailinator inboxes are ever opened.
 */

export interface MailMessage {
  from: string
  subject: string
  received: string
  /** Position of the row inside the page table (internal, used to open it). */
  domIndex?: number
}

export interface MailResult {
  ok: boolean
  found: boolean
  message?: MailMessage
  codes: string[]
  links: string[]
  /** First 300 chars of the plain text, redacted of long tokens, for orientation. */
  preview?: string
  waitedMs?: number
  error?: string
}

const INBOX_URL = 'https://www.mailinator.com/v4/public/inboxes.jsp?to='
const EMPTY_MARKER = /this inbox is currently empty/i

// ---------------------------------------------------------------------------
// Pure helpers (unit tested)
// ---------------------------------------------------------------------------

/** `Tester001@Mailinator.com` or `tester001` -> `tester001`. Anything else -> null. */
export function mailboxName(input: string): string | null {
  const raw = (input ?? '').trim().toLowerCase()
  if (!raw) return null
  const at = raw.indexOf('@')
  const local = at === -1 ? raw : raw.slice(0, at)
  const domain = at === -1 ? 'mailinator.com' : raw.slice(at + 1)
  if (domain !== 'mailinator.com') return null
  return /^[a-z0-9][a-z0-9._+-]{0,63}$/.test(local) ? local : null
}

/** 4-8 digit codes, ignoring years, long numbers and numbers glued to letters. */
export function extractCodes(text: string): string[] {
  const out: string[] = []
  const labelled = /(?:code|otp|pin|token|verification|verify|password)\D{0,25}(\d{4,8})(?!\d)/gi
  for (const m of text.matchAll(labelled)) out.push(m[1])
  const bare = /(?<![\w.@/-])(\d{4,8})(?![\w@/-])/g
  for (const m of text.matchAll(bare)) {
    const n = m[1]
    if (n.length === 4 && /^(19|20)\d\d$/.test(n)) continue
    out.push(n)
  }
  return [...new Set(out)].slice(0, 5)
}

export function extractLinks(urls: string[]): string[] {
  const keep: string[] = []
  for (const url of urls) {
    if (!/^https?:\/\//i.test(url)) continue
    if (/mailinator\.com/i.test(url)) continue
    if (/\.(png|jpe?g|gif|svg|webp)(\?|$)/i.test(url)) continue
    keep.push(url)
  }
  return [...new Set(keep)].slice(0, 10)
}

/** Mailinator shows relative times: "just now", "5 secs ago", "1 minute ago", "2 mins ago". */
export function isFreshReceived(received: string, maxMinutes = 3): boolean {
  const t = received.trim().toLowerCase()
  if (!t) return false
  if (/just now|now|sec/.test(t)) return true
  const m = t.match(/(\d+|a|an)\s*min/)
  if (m) return (m[1] === 'a' || m[1] === 'an' ? 1 : Number(m[1])) <= maxMinutes
  return false
}

export function redactTokens(text: string): string {
  return text.replaceAll(/[A-Za-z0-9_-]{32,}/g, '[token]')
}

export function chromeCandidates(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string[] {
  const list: string[] = []
  if (env.CHROME_PATH) list.push(env.CHROME_PATH)
  if (platform === 'win32') {
    for (const base of [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA]) {
      if (base) list.push(`${base}\\Google\\Chrome\\Application\\chrome.exe`)
    }
  } else if (platform === 'darwin') {
    list.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
  } else {
    list.push('google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser')
  }
  return list
}

// ---------------------------------------------------------------------------
// Browser-backed helper
// ---------------------------------------------------------------------------

export interface MailHelperOptions {
  cdpPort?: number
  /** Profile dir used only when Korah has to launch Chrome itself. */
  userDataDir?: string
  launchChrome?: boolean
  onLog?: (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void
}

export class MailinatorHelper {
  private browser: Browser | null = null
  private page: Page | null = null
  private readonly baselines = new Map<string, { count: number; sigs: Set<string> }>()
  private chain: Promise<unknown> = Promise.resolve()

  constructor(private readonly options: MailHelperOptions = {}) {}

  private get port(): number {
    return this.options.cdpPort ?? 9222
  }

  /** One mail operation at a time (they share a single tab). */
  private serial<T>(job: () => Promise<T>): Promise<T> {
    const run = this.chain.then(job, job)
    this.chain = run.catch(() => {})
    return run
  }

  private log(level: 'INFO' | 'WARN' | 'ERROR', message: string): void {
    this.options.onLog?.(level, message)
  }

  private async attach(): Promise<Browser> {
    if (this.browser?.isConnected()) return this.browser
    const endpoint = `http://127.0.0.1:${this.port}`
    try {
      this.browser = await chromium.connectOverCDP(endpoint)
      return this.browser
    } catch (error) {
      if (this.options.launchChrome === false) throw error
    }
    this.log('INFO', `Chrome is not listening on port ${this.port}; launching it for Mailinator.`)
    this.launchDetached()
    for (let i = 0; i < 20; i += 1) {
      await new Promise((r) => setTimeout(r, 750))
      try {
        this.browser = await chromium.connectOverCDP(endpoint)
        return this.browser
      } catch {
        // keep waiting
      }
    }
    throw new Error(
      `Could not reach Chrome on port ${this.port}. Start Chrome with --remote-debugging-port=${this.port} or set CHROME_PATH.`
    )
  }

  private launchDetached(): void {
    const exe = chromeCandidates().find((c) => !path.isAbsolute(c) || fs.existsSync(c))
    if (!exe) throw new Error('Chrome was not found. Set CHROME_PATH in .env.')
    const profile = this.options.userDataDir ?? path.join(os.tmpdir(), 'korah-mail-chrome-profile')
    const child = spawn(
      exe,
      [
        `--remote-debugging-port=${this.port}`,
        `--user-data-dir=${profile}`,
        '--no-first-run',
        'about:blank',
      ],
      { detached: true, stdio: 'ignore' }
    )
    child.unref()
  }

  private async openInbox(name: string): Promise<Page> {
    const browser = await this.attach()
    const context = browser.contexts()[0] ?? (await browser.newContext())
    if (!this.page || this.page.isClosed()) this.page = await context.newPage()
    await this.page.goto(`${INBOX_URL}${encodeURIComponent(name)}`, {
      waitUntil: 'domcontentloaded',
    })
    // the header row exists immediately: wait for real messages or the "empty" notice
    await this.page
      .waitForFunction(
        (emptyRe) =>
          new RegExp(emptyRe, 'i').test(document.body.innerText) ||
          [...document.querySelectorAll('tbody tr')].some(
            (r) => r.querySelectorAll('td').length >= 4
          ),
        EMPTY_MARKER.source,
        { timeout: 9000 }
      )
      .catch(() => {})
    await this.page.waitForTimeout(700)
    return this.page
  }

  private async readRows(page: Page): Promise<MailMessage[]> {
    return page.evaluate((emptyRe) => {
      const re = new RegExp(emptyRe, 'i')
      const out: { from: string; subject: string; received: string; domIndex: number }[] = []
      const rows = [...document.querySelectorAll('tbody tr')]
      rows.forEach((row, domIndex) => {
        const all = [...row.querySelectorAll('td, th')].map((c) => (c.textContent ?? '').trim())
        if (all.length < 3 || re.test(row.textContent ?? '')) return
        // message rows start with a checkbox cell: the last three cells are what we want
        const cells = all.slice(-3)
        // the table repeats its column titles as a row: not a message
        if (cells[0].toLowerCase() === 'from' && cells[1].toLowerCase() === 'subject') return
        out.push({ from: cells[0], subject: cells[1], received: cells[2], domIndex })
      })
      return out
    }, EMPTY_MARKER.source)
  }

  /** List what is in an inbox right now (newest first). */
  inbox(address: string): Promise<{ ok: boolean; messages: MailMessage[]; error?: string }> {
    return this.serial(async () => {
      const name = mailboxName(address)
      if (!name) return { ok: false, messages: [], error: badAddress(address) }
      try {
        const page = await this.openInbox(name)
        return { ok: true, messages: await this.readRows(page) }
      } catch (error) {
        return { ok: false, messages: [], error: errText(error) }
      }
    })
  }

  /** Remember how many messages exist now, so `wait` only accepts newer mail. */
  mark(address: string): Promise<{ ok: boolean; count?: number; error?: string }> {
    return this.serial(async () => {
      const name = mailboxName(address)
      if (!name) return { ok: false, error: badAddress(address) }
      try {
        const page = await this.openInbox(name)
        const rows = await this.readRows(page)
        const count = rows.length
        this.baselines.set(name, { count, sigs: new Set(rows.map(signature)) })
        return { ok: true, count }
      } catch (error) {
        return { ok: false, error: errText(error) }
      }
    })
  }

  /**
   * Wait for a new message and return its code(s) and link(s).
   * With a prior `mark`, only mail that arrived after it counts. Without one, the
   * newest message is accepted if it arrived within the last few minutes.
   */
  wait(
    address: string,
    opts: { timeoutSec?: number; subjectContains?: string; fromContains?: string } = {}
  ): Promise<MailResult> {
    return this.serial(async () => {
      const started = Date.now()
      const empty: MailResult = { ok: false, found: false, codes: [], links: [] }
      const name = mailboxName(address)
      if (!name) return { ...empty, error: badAddress(address) }
      const timeoutMs = Math.min(Math.max(opts.timeoutSec ?? 90, 5), 300) * 1000
      const baseline = this.baselines.get(name)
      try {
        let page = await this.openInbox(name)
        for (;;) {
          const rows = await this.readRows(page)
          const candidates = rows.filter(
            (r) =>
              (!opts.subjectContains ||
                r.subject.toLowerCase().includes(opts.subjectContains.toLowerCase())) &&
              (!opts.fromContains || r.from.toLowerCase().includes(opts.fromContains.toLowerCase()))
          )
          // new = more messages than at `mark`, or a sender+subject we had not seen
          const fresh = baseline
            ? rows.length > baseline.count
              ? candidates
              : candidates.filter((r) => !baseline.sigs.has(signature(r)))
            : candidates.filter((r, i) => i === 0 && isFreshReceived(r.received))
          const isNew = fresh.length > 0
          if (candidates.length > 0 && isNew) {
            const result = await this.readMessage(page, fresh[0].domIndex ?? 0)
            this.baselines.set(name, { count: rows.length, sigs: new Set(rows.map(signature)) })
            return { ...result, waitedMs: Date.now() - started }
          }
          if (Date.now() - started > timeoutMs) {
            return {
              ...empty,
              ok: true,
              waitedMs: Date.now() - started,
              error: `No new message in ${name}@mailinator.com after ${Math.round(timeoutMs / 1000)}s.`,
            }
          }
          await new Promise((r) => setTimeout(r, 2500))
          page = await this.openInbox(name)
        }
      } catch (error) {
        return { ...empty, error: errText(error), waitedMs: Date.now() - started }
      }
    })
  }

  private async readMessage(page: Page, domIndex: number): Promise<MailResult> {
    const meta = await page.evaluate((index) => {
      const row = document.querySelectorAll('tbody tr')[index]
      const tds = [...(row?.querySelectorAll('td') ?? [])]
      const c = tds.map((x) => (x.textContent ?? '').trim()).slice(-3)
      // click the subject cell through the page itself so rows outside the viewport still open
      ;(tds.at(-2) as HTMLElement | undefined)?.click()
      return { from: c[0] ?? '', subject: c[1] ?? '', received: c[2] ?? '' }
    }, domIndex)
    let text = ''
    let urls: string[] = []
    for (let i = 0; i < 16 && !text; i += 1) {
      await page.waitForTimeout(500)
      const body = await page.evaluate(() => {
        const f = document.getElementById('html_msg_body') as HTMLIFrameElement | null
        const doc = f?.contentDocument
        if (!doc?.body) return { text: '', urls: [] as string[] }
        return {
          text: doc.body.innerText ?? '',
          urls: [...doc.querySelectorAll('a[href]')].map((a) => (a as HTMLAnchorElement).href),
        }
      })
      text = body.text.trim()
      urls = body.urls
    }
    if (!text) {
      const plain = await page.evaluate(() => {
        const f = document.getElementById('texthtml_msg_body') as HTMLIFrameElement | null
        return f?.contentDocument?.body?.innerText ?? ''
      })
      text = plain.trim()
    }
    return {
      ok: true,
      found: true,
      message: meta,
      codes: extractCodes(`${meta.subject}\n${text}`),
      links: extractLinks(urls),
      preview: redactTokens(text.replaceAll(/\s+/g, ' ')).slice(0, 300),
    }
  }

  async close(): Promise<void> {
    try {
      if (this.page && !this.page.isClosed()) await this.page.close()
    } catch {
      // ignore
    }
    this.page = null
    this.browser = null // never close the user's Chrome: we only attached to it
  }
}

function signature(m: MailMessage): string {
  return `${m.from}|${m.subject}`
}

function badAddress(address: string): string {
  return `"${address}" is not a public Mailinator address. Use name@mailinator.com (or just the name).`
}

function errText(error: unknown): string {
  return error instanceof Error ? error.message.split('\n')[0] : String(error)
}
