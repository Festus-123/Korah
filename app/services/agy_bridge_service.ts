import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { ActionLoggerService } from '#services/action_logger'
import type { BridgeActionMessage, BrowserPort, EnginePort } from '#drivers/types'
import {
  type EvidenceUploaderService,
  isHttpUrl,
  isLocalImagePath,
} from '#services/evidence_uploader_service'
import { buildEvidenceHtml, type EvidenceImage, normalizeNotes } from '#services/evidence_composer'

function isPngBase64(b64: string): boolean {
  return b64.startsWith('iVBORw0KGgo')
}

function mimeFor(file: string): string {
  const ext = path.extname(file).toLowerCase()
  if (ext === '.png') return 'image/png'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.bmp') return 'image/bmp'
  return 'image/jpeg'
}
import type { SheetsClientService } from '#services/sheets_client_service'
import type {
  DomSnapshotPayload,
  RunVerdict,
  SheetAddCaseData,
  SheetUpdateResultData,
  TestMode,
} from '#types/protocol'

import type { MailinatorHelper } from '#services/mail_helper'
import type { CredentialsLog } from '#services/credentials_log'

export type LocalBrainMode = 'agy' | 'claude'

export interface AgyBridgeOptions {
  brainMode?: LocalBrainMode
  port?: number
  cdpPort?: number
  browser: BrowserPort
  engine: EnginePort
  /** 'desktop' (Chrome CDP) or 'mobile' (Android over ADB). Defaults to desktop. */
  platform?: 'desktop' | 'mobile'
  sheets: SheetsClientService
  actionLog: ActionLoggerService
  /** Mailinator tab helper (mobile runs): fetch emailed codes/links. Optional. */
  mail?: MailinatorHelper
  /** Private credentials file writer (mobile accounts). Optional. */
  credentials?: CredentialsLog
  /** imgbb uploader for failure screenshots (Evidence column). Optional. */
  evidence?: EvidenceUploaderService
  onLog?: (level: 'INFO' | 'AGENT' | 'WARN' | 'ERROR', message: string) => void
}

/**
 * Localhost-only HTTP control server allowing Agy or Claude Code to drive the
 * live Chrome CDP session, inspect snapshots/elements, save `.zip` traces, and
 * sync Google Sheets (`example.code.gs`) when `QA_BRAIN_MODE` is `agy` or `claude`.
 *
 * Evidence policy enforced on `/sheets/update`:
 *  - `Pass`          -> Evidence column is cleared (no screenshot, no trace).
 *  - `Fail`/`Blocked` -> Evidence must be an image URL. Local image paths are
 *    uploaded to imgbb; `.zip`/other local paths are replaced by the screenshot
 *    URL captured at `/run/finish` (or `/evidence/upload`) for that test ID.
 *  Local `.zip` traces are still saved under `traces/` for debugging only.
 */
export class AgyBridgeService {
  private server: http.Server | null = null
  private boundPort = 0
  private stepCounter = 0
  private readonly brainMode: LocalBrainMode
  private readonly tag: string
  /** Latest uploaded evidence URL keyed by test ID (and run ID). */
  private readonly evidenceUrls = new Map<string, string>()

  constructor(private readonly options: AgyBridgeOptions) {
    this.boundPort = options.port ?? 3344
    this.brainMode = options.brainMode ?? 'agy'
    this.tag = this.brainMode === 'claude' ? 'Claude' : 'Agy'
  }

  get isRunning(): boolean {
    return Boolean(this.server && this.server.listening)
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.boundPort}`
  }

  async start(): Promise<string> {
    if (this.isRunning) {
      return this.baseUrl
    }

    const requestedPort = this.options.port ?? 3344
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res)
    })

    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject)
      this.server!.listen(requestedPort, '127.0.0.1', () => {
        const addr = this.server!.address() as AddressInfo | null
        if (addr) {
          this.boundPort = addr.port
        }
        resolve()
      })
    })

    this.options.actionLog.record({
      direction: 'SYS',
      event: 'LOCAL_BRIDGE_STARTED',
      detail: { brainMode: this.brainMode, url: this.baseUrl },
    })
    return this.baseUrl
  }

  async stop(): Promise<void> {
    if (!this.server) {
      return
    }
    const srv = this.server
    this.server = null
    await new Promise<void>((resolve) => {
      srv.close(() => resolve())
    })
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? '/', this.baseUrl)
      const method = (req.method ?? 'GET').toUpperCase()
      const route = url.pathname.replace(/^\/(?:agy|claude|local)(?=\/|$)/, '')

      if (method === 'GET' && route === '/status') {
        const tabs = this.options.browser.isConnected ? await this.options.browser.listTabs() : []
        this.sendJson(res, 200, {
          ok: true,
          brainMode: this.brainMode,
          platform: this.options.platform ?? 'desktop',
          bridgeUrl: this.baseUrl,
          cdpConnected: this.options.browser.isConnected,
          deviceConnected: this.options.browser.isConnected,
          mailReady: Boolean(this.options.mail),
          cdpPort: this.options.cdpPort ?? 9222,
          sheetsConfigured: this.options.sheets.isConfigured,
          tabs,
          activeRun: this.options.engine.currentRun,
          logFile: this.options.actionLog.textLogPath,
        })
        return
      }

      if (method === 'GET' && route === '/tabs') {
        this.requireBrowser()
        const tabs = await this.options.browser.listTabs()
        this.sendJson(res, 200, { ok: true, tabs })
        return
      }

      if (method === 'GET' && route === '/snapshot') {
        this.requireBrowser()
        const tabParam = url.searchParams.get('tab')
        const tabIndex = tabParam !== null ? Number.parseInt(tabParam, 10) : undefined
        const includeScreenshot = url.searchParams.get('screenshot') !== 'false'
        const snapshot = await this.options.browser.captureSnapshot(
          Number.isNaN(tabIndex as number) ? undefined : tabIndex,
          { includeScreenshot }
        )
        const screenshotPath = await this.persistScreenshot(snapshot)
        this.sendJson(res, 200, {
          ok: true,
          snapshot: this.stripScreenshot(snapshot),
          screenshotPath,
        })
        return
      }

      if (method === 'POST' && route === '/run/start') {
        this.requireBrowser()
        const body = (await this.readJsonBody(req)) as {
          runId?: string
          mode?: TestMode
          testId?: string
          tabIndex?: number
        }
        const runId = body.runId ?? `${this.brainMode}-${Date.now()}`
        const mode: TestMode = body.mode ?? 'DETERMINISTIC'
        this.stepCounter = 0

        const run = await this.options.engine.startRun(runId, mode, body.testId, body.tabIndex)
        this.options.onLog?.(
          'AGENT',
          `[${this.tag}] Run ${runId} started (${mode}${body.testId ? `: ${body.testId}` : ''})`
        )

        const snapshot = await this.options.browser.captureSnapshot(body.tabIndex, {
          includeScreenshot: this.options.engine.shouldIncludeScreenshot(mode),
        })
        const screenshotPath = await this.persistScreenshot(snapshot)
        this.options.actionLog.record({
          direction: 'IN',
          event: `${this.tag.toUpperCase()}_RUN_START`,
          runId,
          detail: { mode, testId: body.testId, url: snapshot.url },
        })
        this.sendJson(res, 200, {
          ok: true,
          run,
          snapshot: this.stripScreenshot(snapshot),
          screenshotPath,
        })
        return
      }

      if (method === 'POST' && route === '/action') {
        this.requireBrowser()
        const body = (await this.readJsonBody(req)) as {
          runId?: string
          stepId?: string
          tabIndex?: number
          action: BridgeActionMessage['action']
          target?: string
          value?: string
          assertOp?: BridgeActionMessage['assertOp']
        }
        if (!body.action) {
          this.sendJson(res, 400, { ok: false, error: 'Missing required "action" field.' })
          return
        }

        this.stepCounter += 1
        const runId =
          body.runId ?? this.options.engine.currentRun?.runId ?? `${this.brainMode}-${Date.now()}`
        const stepId = body.stepId ?? `step-${this.stepCounter}`

        this.options.actionLog.record({
          direction: 'IN',
          event: `${this.tag.toUpperCase()}_EXECUTE_ACTION`,
          runId,
          stepId,
          detail: body,
        })

        const stepResult = await this.options.engine.executeAction({
          type: 'EXECUTE_ACTION',
          runId,
          stepId,
          tabIndex: body.tabIndex,
          action: body.action,
          target: body.target,
          value: body.value,
          assertOp: body.assertOp,
        })

        const snapshot =
          stepResult.status === 'SUCCESS'
            ? this.options.engine.latestSnapshot
            : await this.options.browser
                .captureSnapshot(body.tabIndex, { includeScreenshot: true })
                .catch(() => null)
        const screenshotPath = snapshot ? await this.persistScreenshot(snapshot) : null

        this.sendJson(res, 200, {
          ok: true,
          stepResult,
          snapshot: snapshot ? this.stripScreenshot(snapshot) : null,
          screenshotPath,
        })
        return
      }

      if (method === 'POST' && route === '/run/finish') {
        const body = (await this.readJsonBody(req)) as {
          runId?: string
          verdict?: RunVerdict
          summary?: string
          /** Tab showing the failure (e.g. a 404 tab opened by a link). Defaults to the run's tab. */
          evidenceTabIndex?: number
          /** Extra text for the evidence notes panel (request log, expected vs actual...). */
          evidenceNote?: string | string[]
          /** Extra local images to include below the page screenshot (crops, zooms). */
          evidenceFiles?: string[]
        }
        const current = this.options.engine.currentRun
        const runId = body.runId ?? current?.runId
        if (!runId) {
          this.sendJson(res, 400, { ok: false, error: 'No active runId to finish.' })
          return
        }
        const verdict: RunVerdict = body.verdict ?? 'PASS'
        const testId = current && current.runId === runId ? current.testId : undefined

        // Failing runs: capture the failure screen and upload it BEFORE the trace is closed.
        let evidenceUrl: string | null = null
        let evidenceError: string | undefined
        if (verdict !== 'PASS') {
          try {
            const noteLines = [
              ...(body.summary ? [`Summary: ${body.summary}`] : []),
              ...normalizeNotes(body.evidenceNote),
            ]
            evidenceUrl = await this.composeAndUploadEvidence({
              name: `${testId ?? runId}-${verdict.toLowerCase()}`,
              tabIndex: body.evidenceTabIndex ?? current?.activeTabIndex,
              testId: testId ?? runId,
              verdict,
              notes: noteLines,
              extraFiles: body.evidenceFiles,
            })
            if (evidenceUrl) {
              this.rememberEvidence(evidenceUrl, testId, runId)
            }
          } catch (error) {
            evidenceError = error instanceof Error ? error.message : String(error)
            this.options.onLog?.('WARN', `[${this.tag}] Evidence upload failed: ${evidenceError}`)
          }
        }

        const tracePath = await this.options.engine.finishRun(runId, verdict)
        this.options.actionLog.record({
          direction: 'IN',
          event: `${this.tag.toUpperCase()}_RUN_FINISH`,
          runId,
          detail: { verdict, summary: body.summary, tracePath, evidenceUrl, evidenceError },
        })
        this.options.onLog?.(
          verdict === 'PASS' ? 'INFO' : 'WARN',
          `[${this.tag}] Run ${runId} finished: ${verdict}` +
            (evidenceUrl ? ` | evidence: ${evidenceUrl}` : '')
        )
        this.sendJson(res, 200, {
          ok: true,
          runId,
          verdict,
          tracePath,
          evidenceUrl,
          ...(evidenceError ? { evidenceError } : {}),
        })
        return
      }

      if (method === 'POST' && route === '/evidence/upload') {
        const body = (await this.readJsonBody(req)) as {
          testId?: string
          runId?: string
          tabIndex?: number
          /** Extra local image(s) shown below the live page screenshot (crops, zooms). */
          filePath?: string
          filePaths?: string[]
          /** Notes panel text (what failed, request log, expected vs actual). */
          note?: string | string[]
          /** Set false to skip the live page screenshot (only files + notes). Default true. */
          screenshot?: boolean
          verdict?: string
          name?: string
        }
        this.requireUploader()
        const name = body.name ?? body.testId ?? body.runId ?? `${this.brainMode}-evidence`
        const includeScreenshot = body.screenshot !== false
        if (includeScreenshot) this.requireBrowser()
        const evidenceUrl = await this.composeAndUploadEvidence({
          name,
          tabIndex: body.tabIndex,
          includeScreenshot,
          testId: body.testId,
          verdict: body.verdict ?? 'FAIL',
          notes: body.note,
          extraFiles: [...(body.filePath ? [body.filePath] : []), ...(body.filePaths ?? [])],
        })
        if (evidenceUrl) {
          this.rememberEvidence(evidenceUrl, body.testId, body.runId)
        }
        this.options.actionLog.record({
          direction: 'OUT',
          event: `${this.tag.toUpperCase()}_EVIDENCE_UPLOAD`,
          detail: { testId: body.testId, runId: body.runId, evidenceUrl },
        })
        this.sendJson(res, 200, { ok: Boolean(evidenceUrl), evidenceUrl })
        return
      }

      if (method === 'GET' && route === '/sheets/tabs') {
        const tabs = await this.options.sheets.listSheetTabs()
        this.sendJson(res, 200, { ok: true, tabs })
        return
      }

      if (method === 'GET' && route === '/sheets/cases') {
        const sheet = url.searchParams.get('sheet') || undefined
        const moduleFilter = url.searchParams.get('module') || undefined
        const all = url.searchParams.get('all') === 'true'
        const testCases = await this.options.sheets.fetchTestCases({
          sheet,
          module: moduleFilter,
          all,
        })
        this.sendJson(res, 200, { ok: true, count: testCases.length, testCases })
        return
      }

      if (method === 'POST' && route === '/sheets/update') {
        const body = (await this.readJsonBody(req)) as {
          rowNumber?: number
          id?: string
          sheet?: string
          data: SheetUpdateResultData
        }
        const { data, warnings } = await this.applyEvidencePolicy(body.id, body.data ?? {})
        const result = await this.options.sheets.updateTestResult(
          { rowNumber: body.rowNumber, id: body.id },
          data,
          body.sheet
        )
        this.options.actionLog.record({
          direction: 'OUT',
          event: `${this.tag.toUpperCase()}_SHEETS_UPDATE`,
          detail: { id: body.id, rowNumber: body.rowNumber, sheet: body.sheet, data, warnings },
        })
        this.options.onLog?.(
          'INFO',
          `[${this.tag}] Updated Sheet row ${body.id ?? body.rowNumber} -> ${data.status ?? 'updated'}`
        )
        this.sendJson(res, 200, {
          ok: true,
          result,
          evidence: data.evidence,
          ...(warnings.length ? { warnings } : {}),
        })
        return
      }

      if (method === 'POST' && route === '/sheets/add') {
        const body = (await this.readJsonBody(req)) as {
          sheet?: string
          data: SheetAddCaseData
        }
        const result = await this.options.sheets.addTestCase(body.data ?? {}, body.sheet)
        this.options.actionLog.record({
          direction: 'OUT',
          event: `${this.tag.toUpperCase()}_SHEETS_ADD`,
          detail: { sheet: body.sheet, id: result.id, rowNumber: result.rowNumber },
        })
        this.options.onLog?.(
          'INFO',
          `[${this.tag}] Added test case ${result.id ?? ''} to sheet "${body.sheet ?? 'Test_Suite'}"`
        )
        this.sendJson(res, 200, { ok: true, result })
        return
      }

      if (method === 'POST' && route === '/sheets/rewrite') {
        const body = (await this.readJsonBody(req)) as {
          sheet?: string
          rowNumber?: number
          id?: string
          data: SheetAddCaseData
        }
        const result = await this.options.sheets.rewriteTestCase(
          { rowNumber: body.rowNumber, id: body.id },
          body.data ?? {},
          body.sheet
        )
        this.options.actionLog.record({
          direction: 'OUT',
          event: `${this.tag.toUpperCase()}_SHEETS_REWRITE`,
          detail: { sheet: body.sheet, id: result.id, rowNumber: result.rowNumber },
        })
        this.sendJson(res, 200, { ok: true, result })
        return
      }

      if (route.startsWith('/mail/') || route.startsWith('/credentials/')) {
        await this.handleMailAndCredentials(req, res, method, route, url)
        return
      }

      this.sendJson(res, 404, { ok: false, error: `Unknown route ${method} ${url.pathname}` })
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.sendJson(res, 500, { ok: false, error: msg })
    }
  }

  private requireBrowser(): void {
    if (!this.options.browser.isConnected) {
      throw new Error(
        this.options.platform === 'mobile'
          ? 'No Android device is connected.'
          : 'Chrome CDP is not connected.'
      )
    }
  }

  private requireUploader(): EvidenceUploaderService {
    if (!this.options.evidence?.isConfigured) {
      throw new Error('Evidence upload is not configured (set IMGBB_API_KEY in korah/.env).')
    }
    return this.options.evidence
  }

  private rememberEvidence(url: string, testId?: string, runId?: string): void {
    if (testId) {
      this.evidenceUrls.set(testId.trim().toUpperCase(), url)
    }
    if (runId) {
      this.evidenceUrls.set(`run:${runId}`, url)
    }
  }

  /**
   * Build ONE evidence image and upload it: header (test, verdict, URL, time) +
   * the live page screenshot of `tabIndex` + any extra local images + a notes
   * panel, stacked vertically. Falls back to the plain screenshot if composing
   * fails. Returns null when no uploader is configured or there is nothing to show.
   */
  private async composeAndUploadEvidence(opts: {
    name: string
    tabIndex?: number
    includeScreenshot?: boolean
    testId?: string
    verdict?: string
    notes?: string[] | string
    extraFiles?: string[]
  }): Promise<string | null> {
    const uploader = this.options.evidence
    if (!uploader?.isConfigured) {
      return null
    }
    const images: EvidenceImage[] = []
    let pageUrl: string | undefined
    let pageTitle: string | undefined

    if (opts.includeScreenshot !== false && this.options.browser.isConnected) {
      const snapshot = await this.options.browser.captureSnapshot(opts.tabIndex, {
        includeScreenshot: true,
      })
      pageUrl = snapshot.url
      pageTitle = snapshot.title
      if (snapshot.screenshotB64) {
        await this.persistScreenshot(snapshot)
        images.push({
          label:
            this.options.platform === 'mobile'
              ? 'Phone screenshot'
              : `Page screenshot${typeof opts.tabIndex === 'number' ? ` (tab ${opts.tabIndex})` : ''}`,
          base64: snapshot.screenshotB64,
          ...(isPngBase64(snapshot.screenshotB64) ? { mime: 'image/png' } : {}),
        })
      }
    }
    for (const file of opts.extraFiles ?? []) {
      if (!isLocalImagePath(file)) continue
      const buf = await readFile(file)
      images.push({
        label: path.basename(file),
        base64: buf.toString('base64'),
        mime: mimeFor(file),
      })
    }
    const notes = normalizeNotes(opts.notes)
    if (images.length === 0 && notes.length === 0) {
      return null
    }

    try {
      if (!this.options.browser.isConnected) throw new Error('Not connected for composing')
      const html = buildEvidenceHtml({
        testId: opts.testId ?? opts.name,
        verdict: opts.verdict,
        pageUrl,
        pageTitle,
        capturedAt: new Date().toISOString(),
        images,
        notes,
      })
      const jpeg = await this.options.browser.renderHtmlToJpeg(html)
      return await uploader.uploadBase64(jpeg.toString('base64'), opts.name)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.options.onLog?.(
        'WARN',
        `[${this.tag}] Evidence compose failed (${msg}); uploading plain image.`
      )
      if (images[0]) {
        return uploader.uploadBase64(images[0].base64, opts.name)
      }
      throw error
    }
  }

  /**
   * Pass -> no evidence. Fail/Blocked -> evidence must be an http(s) image URL:
   * local images are uploaded, `.zip`/other paths are swapped for the cached
   * failure screenshot URL of that test (or cleared when none exists).
   */
  private async applyEvidencePolicy(
    id: string | undefined,
    input: SheetUpdateResultData
  ): Promise<{ data: SheetUpdateResultData; warnings: string[] }> {
    const data: SheetUpdateResultData = { ...input }
    const warnings: string[] = []
    const status = (data.status ?? '').toLowerCase()

    if (status === 'pass') {
      data.evidence = ''
      return { data, warnings }
    }
    if (status !== 'fail' && status !== 'blocked') {
      return { data, warnings }
    }

    const given = (data.evidence ?? '').trim()
    if (isHttpUrl(given)) {
      return { data, warnings }
    }
    if (isLocalImagePath(given) && this.options.evidence?.isConfigured) {
      try {
        const url = await this.composeAndUploadEvidence({
          name: id ?? 'qa-evidence',
          testId: id,
          verdict: data.status,
          includeScreenshot: false,
          extraFiles: [given],
          notes: data.actualResult,
        })
        if (!url) throw new Error('nothing to upload')
        data.evidence = url
        if (id) this.rememberEvidence(url, id)
        return { data, warnings }
      } catch (error) {
        warnings.push(
          `Could not upload ${given}: ${error instanceof Error ? error.message : error}`
        )
      }
    }
    const cached = id ? this.evidenceUrls.get(id.trim().toUpperCase()) : undefined
    if (cached) {
      data.evidence = cached
    } else {
      data.evidence = ''
      warnings.push(
        `No evidence URL for ${id ?? 'this row'}: finish the run with a non-PASS verdict or call /evidence/upload first.`
      )
    }
    return { data, warnings }
  }

  private stripScreenshot(snapshot: DomSnapshotPayload): Omit<DomSnapshotPayload, 'screenshotB64'> {
    return {
      tabIndex: snapshot.tabIndex,
      pageId: snapshot.pageId,
      url: snapshot.url,
      title: snapshot.title,
      a11yTree: snapshot.a11yTree,
      elements: snapshot.elements,
      capturedAt: snapshot.capturedAt,
    }
  }

  private async persistScreenshot(snapshot: DomSnapshotPayload): Promise<string | null> {
    if (!snapshot.screenshotB64) {
      return null
    }
    await mkdir(this.options.actionLog.logsDir, { recursive: true })
    const bytes = Buffer.from(snapshot.screenshotB64, 'base64')
    const ext = bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) ? 'png' : 'jpg'
    const filePath = path.join(this.options.actionLog.logsDir, `latest-snapshot.${ext}`)
    await writeFile(filePath, bytes)
    return filePath
  }

  /**
   * Mobile helpers: Mailinator codes (one dedicated Chrome tab) and the private
   * credentials file. Passwords are written to the file but never echoed back.
   */
  private async handleMailAndCredentials(
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    route: string,
    url: URL
  ): Promise<void> {
    const mail = this.options.mail
    const creds = this.options.credentials
    if (route.startsWith('/mail/')) {
      if (!mail) {
        this.sendJson(res, 400, {
          ok: false,
          error: 'Mail helper is not enabled (mobile platform only).',
        })
        return
      }
      if (method === 'GET' && route === '/mail/inbox') {
        this.sendJson(res, 200, await mail.inbox(url.searchParams.get('address') ?? ''))
        return
      }
      const body = (method === 'POST' ? await this.readJsonBody(req) : {}) as {
        address?: string
        timeoutSec?: number
        subjectContains?: string
        fromContains?: string
      }
      if (method === 'POST' && route === '/mail/mark') {
        this.sendJson(res, 200, await mail.mark(body.address ?? ''))
        return
      }
      if (method === 'POST' && route === '/mail/wait') {
        const result = await mail.wait(body.address ?? '', {
          timeoutSec: body.timeoutSec,
          subjectContains: body.subjectContains,
          fromContains: body.fromContains,
        })
        this.options.actionLog.record({
          direction: 'SYS',
          event: 'MAIL_WAIT',
          detail: { address: body.address, found: result.found, codes: result.codes.length },
        })
        this.sendJson(res, 200, result)
        return
      }
    }
    if (route.startsWith('/credentials/')) {
      if (!creds) {
        this.sendJson(res, 400, { ok: false, error: 'Credentials log is not enabled.' })
        return
      }
      if (method === 'GET' && route === '/credentials/mobile/next') {
        const next = creds.suggest()
        // the suggested password follows the documented pattern; it is returned so the app can be filled
        this.sendJson(res, 200, { ok: true, ...next, used: creds.list().count })
        return
      }
      if (method === 'POST' && route === '/credentials/mobile') {
        const body = (await this.readJsonBody(req)) as {
          email?: string
          password?: string
          app?: string
          status?: string
          note?: string
        }
        const result = creds.add({
          email: body.email ?? '',
          password: body.password ?? '',
          app: body.app ?? '',
          status: body.status ?? 'created',
          note: body.note,
        })
        this.options.actionLog.record({
          direction: 'SYS',
          event: 'CREDENTIALS_LOGGED',
          detail: {
            platform: 'mobile',
            email: body.email,
            result: result.ok ? result.action : 'rejected',
          },
        })
        this.sendJson(res, result.ok ? 200 : 400, { ...result, file: creds.file, tag: 'MOBILE' })
        return
      }
    }
    this.sendJson(res, 404, { ok: false, error: `Unknown route ${method} ${url.pathname}` })
  }

  private async readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = []
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim()
    if (!raw) {
      return {}
    }
    return JSON.parse(raw) as Record<string, unknown>
  }

  private sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
    res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(payload))
  }
}
