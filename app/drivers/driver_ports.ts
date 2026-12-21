/**
 * Adapters that let the existing local bridge (HTTP control server) and CLI drive
 * any `KorahDriver`. The bridge only knows `BrowserPort` / `EnginePort`; on desktop
 * the original Chrome classes satisfy those, on mobile these adapters do.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type {
  DomSnapshotPayload,
  InterventionReason,
  InteractiveElementRef,
  RunDeterministicPlanMessage,
  RunVerdict,
  StepResultMessage,
  TabInfo,
  TestMode,
} from '#types/protocol'
import type { RunState } from '#services/execution_engine_service'
import { redactSensitiveText } from '#services/redaction'
import type {
  BridgeActionMessage,
  BrowserPort,
  DriverAction,
  DriverActionType,
  EnginePort,
  KorahDriver,
  Observation,
  SnapshotRequest,
} from '#drivers/types'

export function observationToSnapshot(
  obs: Observation,
  appLabel: string,
  pageId = 'app'
): DomSnapshotPayload {
  const elements: InteractiveElementRef[] = obs.elements.map((el) => ({
    ref: el.ref,
    role: el.role,
    name: el.sensitive ? `[SENSITIVE:${el.role}]` : redactSensitiveText(el.label),
    selector: el.locator ?? el.ref,
    tag: el.role,
    redacted: el.sensitive || undefined,
  }))
  return {
    tabIndex: 0,
    pageId,
    url: obs.screenId,
    title: obs.title ?? appLabel,
    a11yTree: obs.rawText,
    elements,
    screenshotB64: obs.screenshotPng ? obs.screenshotPng.toString('base64') : undefined,
    capturedAt: new Date().toISOString(),
  }
}

/** Chrome-free stand-in for `CdpBrowserService` over any driver. One "tab" = the app. */
export class DriverBrowserAdapter implements BrowserPort {
  private connected = false

  constructor(
    private readonly driver: KorahDriver,
    private readonly appLabel: string,
    private readonly renderer?: (html: string, width?: number) => Promise<Buffer>
  ) {}

  get isConnected(): boolean {
    return this.connected
  }

  async connect(): Promise<TabInfo[]> {
    if (!this.connected) {
      await this.driver.connect()
      this.connected = true
    }
    return this.listTabs()
  }

  async disconnect(): Promise<void> {
    if (!this.connected) return
    this.connected = false
    await this.driver.close()
  }

  async listTabs(): Promise<TabInfo[]> {
    if (!this.connected) return []
    return [{ tabIndex: 0, pageId: 'app', title: this.appLabel, url: this.appLabel, active: true }]
  }

  getActiveTabIndex(): number {
    return 0
  }

  async captureSnapshot(
    _tabIndex?: number,
    options: SnapshotRequest = {}
  ): Promise<DomSnapshotPayload> {
    const obs = await this.driver.observe({ includeScreenshot: options.includeScreenshot })
    return observationToSnapshot(obs, this.appLabel)
  }

  async renderHtmlToJpeg(html: string, width = 1600): Promise<Buffer> {
    if (!this.renderer) {
      throw new Error('No HTML renderer available for composite evidence on this platform.')
    }
    return this.renderer(html, width)
  }
}

const DRIVER_ACTIONS: ReadonlySet<string> = new Set<DriverActionType>([
  'click',
  'fill',
  'swipe',
  'scroll',
  'press',
  'key',
  'back',
  'home',
  'wait',
  'assert',
  'goto',
])

export interface MobileEngineOptions {
  tracesDir?: string
  deterministicScreenshots?: boolean
  onLog?: (level: 'INFO' | 'AGENT' | 'WARN' | 'ERROR', message: string) => void
}

/** Mirror of `ExecutionEngineService` for non-browser drivers. */
export class DriverExecutionEngine implements EnginePort {
  private runState: RunState | null = null
  private lastSnap: DomSnapshotPayload | null = null
  private resumeWaiter: (() => void) | null = null
  private readonly tracesDir: string
  private readonly deterministicScreenshots: boolean

  constructor(
    private readonly driver: KorahDriver,
    private readonly appLabel: string,
    private readonly options: MobileEngineOptions = {}
  ) {
    this.tracesDir = options.tracesDir ?? path.resolve(process.cwd(), 'traces')
    this.deterministicScreenshots = options.deterministicScreenshots ?? true
  }

  get currentRun(): RunState | null {
    return this.runState
  }

  get latestSnapshot(): DomSnapshotPayload | null {
    return this.lastSnap
  }

  shouldIncludeScreenshot(mode?: TestMode): boolean {
    const resolved = mode ?? this.runState?.mode
    return resolved === 'EXPLORATORY' ? true : this.deterministicScreenshots
  }

  async startRun(
    runId: string,
    mode: TestMode,
    testId?: string,
    tabIndex?: number
  ): Promise<RunState> {
    await mkdir(this.tracesDir, { recursive: true })
    if (this.driver.resetState && process.env.RESET_APP_BEFORE_CASE === 'true') {
      await this.driver.resetState().catch(() => {})
    }
    this.runState = {
      runId,
      testId,
      mode,
      paused: false,
      aborted: false,
      activeTabIndex: tabIndex ?? 0,
    }
    return this.runState
  }

  pause(reason: InterventionReason = 'MANUAL_PAUSE'): void {
    if (!this.runState) return
    this.runState.paused = true
    this.runState.pauseReason = reason
    this.options.onLog?.(
      'WARN',
      `Execution paused (${reason}). Use the phone (or scrcpy), then type /resume.`
    )
  }

  async resume(): Promise<DomSnapshotPayload | null> {
    if (!this.runState) return null
    this.runState.paused = false
    this.runState.pauseReason = undefined
    this.resumeWaiter?.()
    this.resumeWaiter = null
    return observationToSnapshot(
      await this.driver.observe({ includeScreenshot: true }),
      this.appLabel
    )
  }

  async abort(): Promise<string | null> {
    if (!this.runState) return null
    const runId = this.runState.runId
    this.runState.aborted = true
    this.runState.paused = false
    this.resumeWaiter?.()
    this.resumeWaiter = null
    return this.finishRun(runId, 'ABORTED')
  }

  /** Mobile runs save no Playwright trace; evidence comes from device screenshots. */
  async finishRun(runId: string, _verdict: RunVerdict): Promise<string | null> {
    if (this.runState && this.runState.runId === runId) {
      this.runState = null
    }
    return null
  }

  private async waitIfPaused(): Promise<void> {
    if (!this.runState?.paused) return
    await new Promise<void>((resolve) => {
      this.resumeWaiter = resolve
    })
  }

  async executePlan(plan: RunDeterministicPlanMessage): Promise<void> {
    if (!this.runState || this.runState.runId !== plan.runId) {
      await this.startRun(plan.runId, 'DETERMINISTIC', plan.testId)
    }
    for (const step of plan.steps) {
      if (!this.runState || this.runState.aborted) return
      await this.executeAction({ type: 'EXECUTE_ACTION', runId: plan.runId, ...step })
    }
  }

  async executeAction(msg: BridgeActionMessage): Promise<StepResultMessage> {
    await this.waitIfPaused()
    const base = { type: 'STEP_RESULT' as const, runId: msg.runId, stepId: msg.stepId, tabIndex: 0 }

    if (this.runState?.aborted) {
      return { ...base, status: 'ERROR', detail: 'Run aborted before step execution.', url: '' }
    }
    if (!DRIVER_ACTIONS.has(msg.action)) {
      return {
        ...base,
        status: 'ERROR',
        detail: `Action "${msg.action}" is not supported on mobile. Use click, fill, swipe, back, home, press, wait, assert or goto.`,
        url: '',
      }
    }

    const action = toDriverAction(msg)
    const result = await this.driver.act(action)
    const wantShot = !result.ok || this.shouldIncludeScreenshot()

    let screenId = result.screenId ?? ''
    try {
      // Let the UI settle before reading the next screen.
      if (
        action.type === 'click' ||
        action.type === 'fill' ||
        action.type === 'press' ||
        action.type === 'key'
      ) {
        await new Promise((r) => setTimeout(r, 450))
      }
      const obs = await this.driver.observe({ includeScreenshot: wantShot })
      screenId = obs.screenId
      this.lastSnap = observationToSnapshot(obs, this.appLabel)
    } catch {
      // keep the action result even if the follow-up observation fails
    }

    let errorShot: string | undefined
    if (!result.ok) {
      errorShot = await this.saveErrorScreenshot(msg.runId, msg.stepId)
    }
    return {
      ...base,
      status: result.ok ? 'SUCCESS' : 'ERROR',
      detail: redactSensitiveText(
        result.ok
          ? `${result.detail}${result.warning ? ` | WARNING: ${result.warning}` : ''}`
          : `${result.detail}: ${result.error ?? ''}`
      ),
      url: screenId,
      tracePath: errorShot,
    }
  }

  private async saveErrorScreenshot(runId: string, stepId: string): Promise<string | undefined> {
    try {
      await mkdir(this.tracesDir, { recursive: true })
      const safe = (v: string) => v.replace(/[^a-zA-Z0-9_-]/g, '_')
      const file = path.join(this.tracesDir, `${safe(runId)}-${safe(stepId)}-error.png`)
      await writeFile(file, await this.driver.captureEvidence())
      return file
    } catch {
      return undefined
    }
  }
}

export function toDriverAction(msg: BridgeActionMessage): DriverAction {
  const type = msg.action as DriverActionType
  const action: DriverAction = {
    type,
    target: msg.target,
    value: msg.value,
    assertOp: msg.assertOp,
  }
  if (type === 'swipe' || type === 'scroll') {
    const dir = (msg.value ?? msg.target ?? 'down').toLowerCase()
    if (dir === 'up' || dir === 'down' || dir === 'left' || dir === 'right') {
      action.direction = dir
    } else {
      const nums = (msg.value ?? msg.target ?? '').split(/[ ,]+/).map(Number)
      if (nums.length >= 4 && nums.every((n) => Number.isFinite(n))) {
        action.coords = { x1: nums[0], y1: nums[1], x2: nums[2], y2: nums[3], durationMs: nums[4] }
      } else {
        action.direction = 'down'
      }
    }
  }
  return action
}
