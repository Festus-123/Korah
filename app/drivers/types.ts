/**
 * Platform-neutral driver contract.
 *
 * Korah drives one target at a time: desktop Chrome (CDP) or a native Android
 * app (ADB). Everything above the driver (the local bridge used by Claude Code
 * / Agy, verdict logic, evidence composer) talks to this contract only.
 *
 * Where a future driver plugs in:
 *   - `AppiumDriver`  (Android emulators / iOS via Appium)  -> implements KorahDriver
 *   - `IosDriver`     (xcrun simctl + XCUITest, macOS only)  -> implements KorahDriver
 *   - `HttpDriver`    (API / backend targets, see draft.md)  -> implements KorahDriver
 * Add the new class under `app/drivers/`, extend `Platform`, and register it in
 * `createPlatformStack()` (app/drivers/platform_stack.ts). No other file changes.
 */

import type {
  DomSnapshotPayload,
  ExecuteActionMessage,
  RunDeterministicPlanMessage,
  InterventionReason,
  RunVerdict,
  StepResultMessage,
  TabInfo,
  TestMode,
} from '#types/protocol'
import type { RunState } from '#services/execution_engine_service'

export type Platform = 'desktop' | 'mobile'

export interface ElementBounds {
  x1: number
  y1: number
  x2: number
  y2: number
  cx: number
  cy: number
  w: number
  h: number
}

export interface ObservedElement {
  /** `e1`, `e2`, ... valid only until the next `act()` call. */
  ref: string
  role: string
  /** Visible text or accessibility label (redacted when sensitive). */
  label: string
  interactive: boolean
  bounds?: ElementBounds
  /** Resource id (mobile) or CSS selector (desktop). */
  locator?: string
  sensitive?: boolean
}

export interface Observation {
  /** URL for desktop, `package/Activity` for mobile. */
  screenId: string
  title?: string
  elements: ObservedElement[]
  /** Compact, prompt-ready text of the screen. */
  rawText: string
  screenshotPng?: Buffer
  /** True when the structured dump failed and only a screenshot is trustworthy. */
  degraded?: boolean
  note?: string
}

export type DriverActionType =
  | 'click'
  | 'fill'
  | 'swipe'
  | 'scroll'
  | 'press'
  | 'key'
  | 'back'
  | 'home'
  | 'wait'
  | 'assert'
  | 'goto'

export interface DriverAction {
  type: DriverActionType
  /** Element ref (`e3`), selector, URL, or screen name depending on the action. */
  target?: string
  value?: string
  assertOp?: string
  direction?: 'up' | 'down' | 'left' | 'right'
  coords?: { x1: number; y1: number; x2: number; y2: number; durationMs?: number }
}

export interface ActionResult {
  ok: boolean
  detail: string
  screenId?: string
  /** Non-fatal warning (for example a stripped character). */
  warning?: string
  error?: string
}

export interface GotoResult {
  ok: boolean
  location: string
  error?: string
}

export interface KorahDriver {
  readonly platform: Platform
  connect(): Promise<void>
  goto(target: string): Promise<GotoResult>
  observe(options?: { includeScreenshot?: boolean }): Promise<Observation>
  act(action: DriverAction): Promise<ActionResult>
  resetState?(): Promise<void>
  /** PNG bytes of the current screen. */
  captureEvidence(): Promise<Buffer>
  close(): Promise<void>
}

// ---------------------------------------------------------------------------
// Ports used by the local bridge / CLI so they no longer depend on the concrete
// Chrome classes. `CdpBrowserService` and `ExecutionEngineService` already
// satisfy these structurally; the mobile adapters implement them over a driver.
// ---------------------------------------------------------------------------

export interface SnapshotRequest {
  includeScreenshot?: boolean
  maxA11yChars?: number
}

export type MobileOnlyAction = 'swipe' | 'scroll' | 'back' | 'home' | 'key'

export interface BridgeActionMessage extends Omit<ExecuteActionMessage, 'action' | 'assertOp'> {
  action: ExecuteActionMessage['action'] | MobileOnlyAction
  assertOp?: ExecuteActionMessage['assertOp'] | string
}

export interface BrowserPort {
  readonly isConnected: boolean
  connect(port?: number): Promise<TabInfo[]>
  disconnect(): Promise<void>
  listTabs(): Promise<TabInfo[]>
  getActiveTabIndex(): number
  captureSnapshot(tabIndex?: number, options?: SnapshotRequest): Promise<DomSnapshotPayload>
  renderHtmlToJpeg(html: string, width?: number): Promise<Buffer>
}

export interface EnginePort {
  readonly currentRun: RunState | null
  readonly latestSnapshot: DomSnapshotPayload | null
  shouldIncludeScreenshot(mode?: TestMode): boolean
  startRun(runId: string, mode: TestMode, testId?: string, tabIndex?: number): Promise<RunState>
  executeAction(msg: BridgeActionMessage): Promise<StepResultMessage>
  executePlan(plan: RunDeterministicPlanMessage): Promise<void>
  finishRun(runId: string, verdict: RunVerdict): Promise<string | null>
  pause(reason?: InterventionReason): void
  resume(): Promise<DomSnapshotPayload | null>
  abort(): Promise<string | null>
}
