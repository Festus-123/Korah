import type { CdpBrowserService } from '#services/cdp_browser_service'
import type { ExecutionEngineService } from '#services/execution_engine_service'
import type { ActionType, AssertOperator } from '#types/protocol'
import type {
  ActionResult,
  DriverAction,
  GotoResult,
  KorahDriver,
  Observation,
} from '#drivers/types'

const DESKTOP_ACTIONS: ReadonlySet<string> = new Set([
  'click',
  'fill',
  'press',
  'wait',
  'assert',
  'goto',
])

/**
 * `KorahDriver` view of the existing Chrome stack. It delegates to the unchanged
 * `CdpBrowserService` (port 9222 attach, tabs, snapshots, tracing) and
 * `ExecutionEngineService` (Playwright actions and assertions), so desktop
 * behaviour is exactly what it was before the driver abstraction.
 */
export class DesktopWebDriver implements KorahDriver {
  readonly platform = 'desktop' as const
  private stepSeq = 0

  constructor(
    private readonly browser: CdpBrowserService,
    private readonly engine: ExecutionEngineService,
    private readonly cdpPort = 9222
  ) {}

  async connect(): Promise<void> {
    await this.browser.connect(this.cdpPort)
  }

  async goto(target: string): Promise<GotoResult> {
    const result = await this.act({ type: 'goto', target })
    return { ok: result.ok, location: result.screenId ?? target, error: result.error }
  }

  async observe(options: { includeScreenshot?: boolean } = {}): Promise<Observation> {
    const snap = await this.browser.captureSnapshot(undefined, {
      includeScreenshot: options.includeScreenshot,
    })
    return {
      screenId: snap.url,
      title: snap.title,
      elements: snap.elements.map((el) => ({
        ref: el.ref,
        role: el.role,
        label: el.name,
        interactive: true,
        locator: el.selector,
        sensitive: el.redacted,
      })),
      rawText: snap.a11yTree,
      screenshotPng: snap.screenshotB64 ? Buffer.from(snap.screenshotB64, 'base64') : undefined,
    }
  }

  async act(action: DriverAction): Promise<ActionResult> {
    if (!DESKTOP_ACTIONS.has(action.type)) {
      return {
        ok: false,
        detail: 'Unsupported on desktop',
        error: `Action "${action.type}" is mobile-only. Desktop supports ${[...DESKTOP_ACTIONS].join(', ')}.`,
      }
    }
    this.stepSeq += 1
    const result = await this.engine.executeAction({
      type: 'EXECUTE_ACTION',
      runId: this.engine.currentRun?.runId ?? 'desktop-driver',
      stepId: `driver-${this.stepSeq}`,
      action: action.type as ActionType,
      target: action.target,
      value: action.value,
      assertOp: action.assertOp as AssertOperator | undefined,
    })
    return {
      ok: result.status === 'SUCCESS',
      detail: result.detail,
      screenId: result.url,
      error: result.status === 'SUCCESS' ? undefined : result.detail,
    }
  }

  async captureEvidence(): Promise<Buffer> {
    const page = this.browser.getPage()
    return page.screenshot({ type: 'png', fullPage: false })
  }

  async close(): Promise<void> {
    await this.browser.disconnect()
  }
}
