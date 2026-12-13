import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { ActionLoggerService } from '#services/action_logger'
import type { CdpBrowserService } from '#services/cdp_browser_service'
import type { ExecutionEngineService } from '#services/execution_engine_service'
import type { SheetsClientService } from '#services/sheets_client_service'
import type {
  ActionType,
  AssertOperator,
  DomSnapshotPayload,
  RunVerdict,
  SheetAddCaseData,
  SheetUpdateResultData,
  TestMode,
} from '#types/protocol'

export type LocalBrainMode = 'agy' | 'claude'

export interface AgyBridgeOptions {
  brainMode?: LocalBrainMode
  port?: number
  cdpPort?: number
  browser: CdpBrowserService
  engine: ExecutionEngineService
  sheets: SheetsClientService
  actionLog: ActionLoggerService
  onLog?: (level: 'INFO' | 'AGENT' | 'WARN' | 'ERROR', message: string) => void
}

/**
 * Localhost-only HTTP control server allowing Agy or Claude Code to drive the
 * live Chrome CDP session, inspect snapshots/elements, save `.zip` traces, and
 * sync Google Sheets (`example.code.gs`) when `QA_BRAIN_MODE` is `agy` or `claude`.
 */
export class AgyBridgeService {
  private server: http.Server | null = null
  private boundPort = 0
  private stepCounter = 0
  private readonly brainMode: LocalBrainMode
  private readonly tag: string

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
          bridgeUrl: this.baseUrl,
          cdpConnected: this.options.browser.isConnected,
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
          action: ActionType
          target?: string
          value?: string
          assertOp?: AssertOperator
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
        }
        const runId = body.runId ?? this.options.engine.currentRun?.runId
        if (!runId) {
          this.sendJson(res, 400, { ok: false, error: 'No active runId to finish.' })
          return
        }
        const verdict: RunVerdict = body.verdict ?? 'PASS'
        const tracePath = await this.options.engine.finishRun(runId, verdict)
        this.options.actionLog.record({
          direction: 'IN',
          event: `${this.tag.toUpperCase()}_RUN_FINISH`,
          runId,
          detail: { verdict, summary: body.summary, tracePath },
        })
        this.options.onLog?.(
          verdict === 'PASS' ? 'INFO' : 'WARN',
          `[${this.tag}] Run ${runId} finished: ${verdict}${tracePath ? ` | trace: ${tracePath}` : ''}`
        )
        this.sendJson(res, 200, { ok: true, runId, verdict, tracePath })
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
        const result = await this.options.sheets.updateTestResult(
          { rowNumber: body.rowNumber, id: body.id },
          body.data ?? {},
          body.sheet
        )
        this.options.actionLog.record({
          direction: 'OUT',
          event: `${this.tag.toUpperCase()}_SHEETS_UPDATE`,
          detail: { id: body.id, rowNumber: body.rowNumber, sheet: body.sheet, data: body.data },
        })
        this.options.onLog?.(
          'INFO',
          `[${this.tag}] Updated Sheet row ${body.id ?? body.rowNumber} -> ${body.data?.status ?? 'updated'}`
        )
        this.sendJson(res, 200, { ok: true, result })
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

      this.sendJson(res, 404, { ok: false, error: `Unknown route ${method} ${url.pathname}` })
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.sendJson(res, 500, { ok: false, error: msg })
    }
  }

  private requireBrowser(): void {
    if (!this.options.browser.isConnected) {
      throw new Error('Chrome CDP is not connected.')
    }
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
    const filePath = path.join(this.options.actionLog.logsDir, 'latest-snapshot.jpg')
    await writeFile(filePath, Buffer.from(snapshot.screenshotB64, 'base64'))
    return filePath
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
