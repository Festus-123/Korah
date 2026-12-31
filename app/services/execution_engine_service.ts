import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import type { Locator, Page } from 'playwright'
import type {
  ActionType,
  AssertOperator,
  DomSnapshotPayload,
  ExecuteActionMessage,
  InterventionReason,
  RunDeterministicPlanMessage,
  RunVerdict,
  StepResultMessage,
  TestMode,
} from '#types/protocol'
import type { CdpBrowserService } from '#services/cdp_browser_service'
import { redactSensitiveText } from '#services/redaction'

export interface ExecutionCallbacks {
  onStepResult: (result: StepResultMessage) => void
  onSnapshot: (snapshot: DomSnapshotPayload, runId: string, stepId?: string) => void
  onLog: (level: 'INFO' | 'AGENT' | 'WARN' | 'ERROR', message: string) => void
}

export interface RunState {
  runId: string
  testId?: string
  mode: TestMode
  paused: boolean
  pauseReason?: InterventionReason
  aborted: boolean
  activeTabIndex: number
  lastTracePath?: string
}

export interface ExecutionEngineOptions {
  tracesDir?: string
  deterministicScreenshots?: boolean
}

export class ExecutionEngineService {
  private runState: RunState | null = null
  private resumeWaiter: (() => void) | null = null
  private readonly tracesDir: string
  private readonly deterministicScreenshots: boolean
  private lastSnapshot: DomSnapshotPayload | null = null

  constructor(
    private readonly browser: CdpBrowserService,
    private readonly callbacks: ExecutionCallbacks,
    options?: string | ExecutionEngineOptions
  ) {
    if (typeof options === 'string') {
      this.tracesDir = options
      this.deterministicScreenshots = true
    } else {
      this.tracesDir = options?.tracesDir ?? path.resolve(process.cwd(), 'traces')
      this.deterministicScreenshots = options?.deterministicScreenshots ?? true
    }
  }

  shouldIncludeScreenshot(mode?: TestMode): boolean {
    const resolvedMode = mode ?? this.runState?.mode
    if (resolvedMode === 'EXPLORATORY') {
      return true
    }
    return this.deterministicScreenshots
  }

  get currentRun(): RunState | null {
    return this.runState
  }

  get latestSnapshot(): DomSnapshotPayload | null {
    return this.lastSnapshot
  }

  async startRun(
    runId: string,
    mode: TestMode,
    testId?: string,
    tabIndex?: number
  ): Promise<RunState> {
    await mkdir(this.tracesDir, { recursive: true })
    try {
      await this.browser.startTracing()
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.callbacks.onLog('WARN', `Could not start Playwright tracing: ${msg}`)
    }

    this.runState = {
      runId,
      testId,
      mode,
      paused: false,
      aborted: false,
      activeTabIndex: tabIndex ?? this.browser.getActiveTabIndex(),
    }
    return this.runState
  }

  pause(reason: InterventionReason = 'MANUAL_PAUSE'): void {
    if (!this.runState) {
      return
    }
    this.runState.paused = true
    this.runState.pauseReason = reason
    this.callbacks.onLog(
      'WARN',
      `Execution paused (${reason}). Interact in Chrome, then type /resume.`
    )
  }

  async resume(): Promise<DomSnapshotPayload | null> {
    if (!this.runState) {
      return null
    }
    this.runState.paused = false
    this.runState.pauseReason = undefined
    if (this.resumeWaiter) {
      const resolve = this.resumeWaiter
      this.resumeWaiter = null
      resolve()
    }
    if (!this.browser.isConnected) {
      return null
    }
    return this.browser.captureSnapshot(this.runState.activeTabIndex, { includeScreenshot: true })
  }

  async abort(): Promise<string | null> {
    if (!this.runState) {
      return null
    }
    const runId = this.runState.runId
    this.runState.aborted = true
    this.runState.paused = false
    if (this.resumeWaiter) {
      const resolve = this.resumeWaiter
      this.resumeWaiter = null
      resolve()
    }
    return this.finishRun(runId, 'ABORTED')
  }

  async finishRun(runId: string, verdict: RunVerdict): Promise<string | null> {
    const safeRunId = runId.replace(/[^a-zA-Z0-9_-]/g, '_')
    const traceFile = path.join(this.tracesDir, `${safeRunId}-${verdict.toLowerCase()}.zip`)
    let savedPath: string | null = null
    try {
      savedPath = await this.browser.stopTracing(traceFile)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.callbacks.onLog('WARN', `Could not save Playwright trace: ${msg}`)
    }
    if (this.runState && this.runState.runId === runId) {
      this.runState.lastTracePath = savedPath ?? undefined
      this.runState = null
    }
    return savedPath
  }

  async executePlan(plan: RunDeterministicPlanMessage): Promise<void> {
    if (!this.runState || this.runState.runId !== plan.runId) {
      await this.startRun(plan.runId, 'DETERMINISTIC', plan.testId)
    }

    for (const step of plan.steps) {
      if (!this.runState || this.runState.aborted) {
        return
      }
      await this.waitIfPaused()
      if (!this.runState || this.runState.aborted) {
        return
      }
      await this.executeAction({
        type: 'EXECUTE_ACTION',
        runId: plan.runId,
        ...step,
      })
    }
  }

  async executeAction(msg: ExecuteActionMessage): Promise<StepResultMessage> {
    await this.waitIfPaused()

    if (this.runState?.aborted) {
      const abortedResult: StepResultMessage = {
        type: 'STEP_RESULT',
        runId: msg.runId,
        stepId: msg.stepId,
        tabIndex: msg.tabIndex ?? this.browser.getActiveTabIndex(),
        status: 'ERROR',
        detail: 'Run aborted before step execution.',
        url: '',
      }
      this.callbacks.onStepResult(abortedResult)
      return abortedResult
    }

    const tabIndex =
      msg.tabIndex ?? this.runState?.activeTabIndex ?? this.browser.getActiveTabIndex()
    let currentUrl = ''

    try {
      const detail = await this.performBrowserAction(
        msg.action,
        tabIndex,
        msg.target,
        msg.value,
        msg.assertOp
      )
      const resolvedTabIndex =
        msg.action === 'switch_tab' && msg.target
          ? Number.parseInt(msg.target, 10)
          : msg.action === 'new_tab'
            ? this.browser.getActiveTabIndex()
            : tabIndex

      if (this.runState) {
        this.runState.activeTabIndex = Number.isNaN(resolvedTabIndex) ? tabIndex : resolvedTabIndex
      }

      const page = this.browser.getPage(this.runState?.activeTabIndex)
      if (msg.action === 'goto') {
        await page.waitForLoadState('networkidle', { timeout: 2000 }).catch(() => {})
        await page.waitForTimeout(700)
      } else if (['click', 'fill', 'select', 'upload', 'press'].includes(msg.action)) {
        await page.waitForLoadState('domcontentloaded', { timeout: 2500 }).catch(() => {})
        await page.waitForTimeout(350)
      }
      currentUrl = page.url()

      const result: StepResultMessage = {
        type: 'STEP_RESULT',
        runId: msg.runId,
        stepId: msg.stepId,
        tabIndex: this.runState?.activeTabIndex ?? tabIndex,
        status: 'SUCCESS',
        detail,
        url: currentUrl,
      }
      this.callbacks.onStepResult(result)

      const snapshot = await this.browser.captureSnapshot(this.runState?.activeTabIndex, {
        includeScreenshot: this.shouldIncludeScreenshot(),
      })
      this.lastSnapshot = snapshot
      this.callbacks.onSnapshot(snapshot, msg.runId, msg.stepId)
      return result
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : String(error)
      const safeDetail = redactSensitiveText(rawMessage)
      try {
        currentUrl = this.browser.getPage(tabIndex).url()
      } catch {
        currentUrl = ''
      }

      const screenshotPath = await this.saveErrorScreenshot(msg.runId, msg.stepId, tabIndex)
      const result: StepResultMessage = {
        type: 'STEP_RESULT',
        runId: msg.runId,
        stepId: msg.stepId,
        tabIndex,
        status: 'ERROR',
        detail: safeDetail,
        url: currentUrl,
        tracePath: screenshotPath ?? undefined,
      }
      this.callbacks.onStepResult(result)
      return result
    }
  }

  private async waitIfPaused(): Promise<void> {
    if (!this.runState?.paused) {
      return
    }
    await new Promise<void>((resolve) => {
      this.resumeWaiter = resolve
    })
  }

  private async performBrowserAction(
    action: ActionType,
    tabIndex: number,
    target?: string,
    value?: string,
    assertOp?: AssertOperator
  ): Promise<string> {
    switch (action) {
      case 'goto': {
        if (!target) {
          throw new Error('goto action requires a target URL.')
        }
        const page = this.browser.getPage(tabIndex)
        await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 30_000 })
        return `Navigated to ${page.url()}`
      }
      case 'new_tab': {
        const created = await this.browser.newTab(target || undefined)
        return `Opened tab #${created.tabIndex} (${created.url})`
      }
      case 'switch_tab': {
        const idx = Number.parseInt(target ?? '0', 10)
        if (Number.isNaN(idx)) {
          throw new Error(`Invalid tab index "${target}" for switch_tab.`)
        }
        const switched = await this.browser.switchTab(idx)
        return `Switched to tab #${switched.tabIndex} (${switched.url})`
      }
      case 'click': {
        const locator = this.resolveTargetLocator(tabIndex, target)
        await locator.click({ timeout: 15_000 })
        return `Clicked "${target}"`
      }
      case 'fill': {
        const locator = this.resolveTargetLocator(tabIndex, target)
        await locator.fill(value ?? '', { timeout: 15_000 })
        return `Filled "${target}"`
      }
      case 'select': {
        const locator = this.resolveTargetLocator(tabIndex, target)
        const chosen = value ?? ''
        await locator.selectOption({ label: chosen }, { timeout: 15_000 })
        return `Selected "${chosen}" in "${target}"`
      }
      case 'upload': {
        const locator = this.resolveTargetLocator(tabIndex, target)
        await locator.setInputFiles(value ?? '', { timeout: 15_000 })
        return `Uploaded "${value}" to "${target}"`
      }
      case 'press': {
        const page = this.browser.getPage(tabIndex)
        if (target) {
          const locator = this.resolveTargetLocator(tabIndex, target)
          await locator.press(value ?? 'Enter', { timeout: 15_000 })
        } else {
          await page.keyboard.press(value ?? 'Enter')
        }
        return `Pressed "${value ?? 'Enter'}"`
      }
      case 'wait': {
        const ms = Math.min(Math.max(Number.parseInt(value ?? '1000', 10) || 1000, 50), 30_000)
        const page = this.browser.getPage(tabIndex)
        await page.waitForTimeout(ms)
        return `Waited ${ms}ms`
      }
      case 'assert': {
        return this.runAssertion(tabIndex, target, value, assertOp ?? 'visible')
      }
    }
  }

  /**
   * Resolve an element ref (`e12`) or CSS/Playwright selector. Actions act on the
   * first match; pass `all: true` to get every match (needed for `count`).
   */
  private resolveTargetLocator(
    tabIndex: number,
    target?: string,
    options: { all?: boolean } = {}
  ): Locator {
    if (!target || !target.trim()) {
      throw new Error('Action requires a target selector or element ref.')
    }
    const page: Page = this.browser.getPage(tabIndex)
    const refEntry = this.browser.resolveElementRef(tabIndex, target)
    const locator = page.locator(refEntry ? refEntry.selector : target)
    return options.all ? locator : locator.first()
  }

  private async runAssertion(
    tabIndex: number,
    target: string | undefined,
    expected: string | undefined,
    op: AssertOperator
  ): Promise<string> {
    const page = this.browser.getPage(tabIndex)

    if (op === 'url_equals') {
      const actual = page.url()
      if (actual !== (expected ?? target ?? '')) {
        throw new Error(`Expected URL "${expected ?? target}" but found "${actual}".`)
      }
      return `Assertion passed: url_equals "${actual}"`
    }

    if (op === 'url_contains') {
      const needle = expected ?? target ?? ''
      const actual = page.url()
      if (!actual.includes(needle)) {
        throw new Error(`Expected URL "${actual}" to contain "${needle}".`)
      }
      return `Assertion passed: url_contains "${needle}"`
    }

    const locator = this.resolveTargetLocator(tabIndex, target)

    if (op === 'visible') {
      await locator.waitFor({ state: 'visible', timeout: 10_000 })
      return `Assertion passed: "${target}" is visible`
    }

    if (op === 'hidden') {
      await locator.waitFor({ state: 'hidden', timeout: 10_000 })
      return `Assertion passed: "${target}" is hidden`
    }

    if (op === 'count') {
      const want = Number.parseInt(expected ?? '1', 10)
      // Count every match, not just the first (resolveTargetLocator narrows to .first()).
      const actual = await this.resolveTargetLocator(tabIndex, target, { all: true }).count()
      if (actual !== want) {
        throw new Error(`Expected count ${want} for "${target}", got ${actual}.`)
      }
      return `Assertion passed: count(${target}) == ${want}`
    }

    const rawText = await locator.innerText({ timeout: 10_000 })
    const text = rawText.trim()
    const needle = expected ?? ''
    if (op === 'equals' && text !== needle) {
      throw new Error(`Expected text "${needle}" on "${target}", got "${text}".`)
    }
    if (op === 'contains' && !text.includes(needle)) {
      throw new Error(`Expected "${target}" text "${text}" to contain "${needle}".`)
    }
    return `Assertion passed: ${op} "${needle}"`
  }

  private async saveErrorScreenshot(
    runId: string,
    stepId: string,
    tabIndex: number
  ): Promise<string | null> {
    try {
      await mkdir(this.tracesDir, { recursive: true })
      const safeRun = runId.replace(/[^a-zA-Z0-9_-]/g, '_')
      const safeStep = stepId.replace(/[^a-zA-Z0-9_-]/g, '_')
      const filePath = path.join(this.tracesDir, `${safeRun}-${safeStep}-error.jpg`)
      const page = this.browser.getPage(tabIndex)
      await page.screenshot({ path: filePath, type: 'jpeg', quality: 70 })
      return filePath
    } catch {
      return null
    }
  }
}
