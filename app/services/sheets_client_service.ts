import type { SheetAddCaseData, SheetTestCase, SheetUpdateResultData } from '#types/protocol'

export interface SheetsClientOptions {
  webAppUrl?: string
  token?: string
  fetchImpl?: typeof fetch
}

export interface FetchTestCasesOptions {
  all?: boolean
  module?: string
  sheet?: string
}

export interface AppsScriptResponse {
  status?: string
  error?: string
  sheet?: string
  tabs?: string[]
  count?: number
  testCases?: SheetTestCase[]
  message?: string
  id?: string
  rowNumber?: number
}

/**
 * Adapter for the user's Google Apps Script Web App (`example.code.gs`).
 *
 * Supports multiple tabs in the same Google Sheet via `sheet` (`?sheet=<tab>`
 * on `doGet` and `body.sheet` on `doPost`), plus `?action=list_tabs`.
 */
export class SheetsClientService {
  private readonly webAppUrl: string
  private readonly token: string
  private readonly fetchImpl: typeof fetch

  constructor(options: SheetsClientOptions = {}) {
    this.webAppUrl = (options.webAppUrl ?? '').trim()
    this.token = (options.token ?? '').trim()
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  get isConfigured(): boolean {
    return Boolean(this.webAppUrl)
  }

  async listSheetTabs(): Promise<string[]> {
    this.ensureConfigured()
    const url = new URL(this.webAppUrl)
    url.searchParams.set('action', 'list_tabs')
    if (this.token) {
      url.searchParams.set('token', this.token)
    }

    const response = await this.fetchImpl(url.toString(), {
      method: 'GET',
      redirect: 'follow',
    })
    const data = await this.parseJsonResponse(response, 'doGet(list_tabs)')
    return data.tabs ?? []
  }

  async fetchTestCases(options: FetchTestCasesOptions = {}): Promise<SheetTestCase[]> {
    this.ensureConfigured()
    const url = new URL(this.webAppUrl)
    if (this.token) {
      url.searchParams.set('token', this.token)
    }
    if (options.sheet) {
      url.searchParams.set('sheet', options.sheet.trim())
    }
    if (options.all) {
      url.searchParams.set('all', 'true')
    }
    if (options.module) {
      url.searchParams.set('module', options.module)
    }

    const response = await this.fetchImpl(url.toString(), {
      method: 'GET',
      redirect: 'follow',
    })

    const data = await this.parseJsonResponse(response, 'doGet')
    return data.testCases ?? []
  }

  async fetchPendingTestCases(moduleFilter?: string, sheet?: string): Promise<SheetTestCase[]> {
    return this.fetchTestCases({ all: false, module: moduleFilter, sheet })
  }

  async updateTestResult(
    identifier: { rowNumber?: number; id?: string },
    data: SheetUpdateResultData,
    sheet?: string
  ): Promise<AppsScriptResponse> {
    if (!identifier.rowNumber && !identifier.id) {
      throw new Error('updateTestResult requires either rowNumber or id.')
    }
    return this.postAction({
      action: 'update_result',
      ...(sheet ? { sheet: sheet.trim() } : {}),
      ...(identifier.rowNumber ? { rowNumber: identifier.rowNumber } : {}),
      ...(identifier.id ? { id: identifier.id } : {}),
      data,
    })
  }

  /** Rewrites an existing case in place (all columns incl. ID). Needs the `update_case` Apps Script action. */
  async rewriteTestCase(
    identifier: { rowNumber?: number; id?: string },
    data: SheetAddCaseData,
    sheet?: string
  ): Promise<AppsScriptResponse> {
    if (!identifier.rowNumber && !identifier.id) {
      throw new Error('rewriteTestCase requires either rowNumber or id.')
    }
    return this.postAction({
      action: 'update_case',
      ...(sheet ? { sheet: sheet.trim() } : {}),
      ...(identifier.rowNumber ? { rowNumber: identifier.rowNumber } : {}),
      ...(identifier.id ? { id: identifier.id } : {}),
      data,
    })
  }

  async addTestCase(data: SheetAddCaseData, sheet?: string): Promise<AppsScriptResponse> {
    return this.postAction({
      action: 'add_case',
      ...(sheet ? { sheet: sheet.trim() } : {}),
      data,
    })
  }

  private async postAction(payload: Record<string, unknown>): Promise<AppsScriptResponse> {
    this.ensureConfigured()

    const body = {
      ...(this.token ? { token: this.token } : {}),
      ...payload,
    }

    const response = await this.fetchImpl(this.webAppUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      redirect: 'follow',
    })

    return this.parseJsonResponse(response, `doPost(${String(payload.action)})`)
  }

  private async parseJsonResponse(response: Response, label: string): Promise<AppsScriptResponse> {
    if (!response.ok) {
      throw new Error(`Sheets ${label} failed (${response.status} ${response.statusText})`)
    }
    const text = await response.text()
    if (!text) {
      return { status: 'ok' }
    }
    let parsed: AppsScriptResponse
    try {
      parsed = JSON.parse(text) as AppsScriptResponse
    } catch {
      throw new Error(`Sheets ${label} returned non-JSON response: ${text.slice(0, 120)}`)
    }
    if (parsed.error) {
      throw new Error(`Sheets ${label} error: ${parsed.error}`)
    }
    return parsed
  }

  private ensureConfigured(): void {
    if (!this.webAppUrl) {
      throw new Error(
        'Google Sheets Web App URL is not configured (set QA_SHEET_WEBAPP_URL or --sheet-url).'
      )
    }
  }
}
