/**
 * Shared JSON contract between the local Korah (Hands) and Nebula (Brain),
 * plus Google Sheets record structures.
 */

export type TestMode = 'DETERMINISTIC' | 'EXPLORATORY'

export type SheetTestStatus = 'Not Tested' | 'Pass' | 'Fail' | 'Blocked'

export type SheetSeverity = 'Critical' | 'High' | 'Medium' | 'Low' | ''

export type RunVerdict = 'PASS' | 'FAIL' | 'INTERVENED' | 'ABORTED'

export type ActionType =
  'click' | 'fill' | 'select' | 'upload' | 'goto' | 'new_tab' | 'switch_tab' | 'assert' | 'press' | 'wait'

export type AssertOperator =
  'visible' | 'hidden' | 'contains' | 'equals' | 'url_equals' | 'url_contains' | 'count'

export type LogLevel = 'INFO' | 'AGENT' | 'WARN' | 'ERROR'

export type InterventionReason =
  '2FA' | 'CAPTCHA' | 'PAYMENT' | 'DESTRUCTIVE_ACTION' | 'LOW_CONFIDENCE' | 'MANUAL_PAUSE' | string

export type SlashCommandType =
  | '/nebula'
  | '/doc'
  | '/sheet'
  | '/run'
  | '/explore'
  | '/pause'
  | '/resume'
  | '/save-case'
  | '/abort'

export interface TabInfo {
  tabIndex: number
  pageId: string
  title: string
  url: string
  active?: boolean
}

export interface InteractiveElementRef {
  ref: string
  role: string
  name: string
  selector: string
  tag: string
  type?: string
  redacted?: boolean
}

export interface DomSnapshotPayload {
  tabIndex: number
  pageId: string
  url: string
  title: string
  a11yTree: string
  elements: InteractiveElementRef[]
  screenshotB64?: string
  capturedAt: string
}

export interface SheetTestCase {
  rowNumber?: number
  sheetTab?: string
  id: string
  featureModule: string
  testDescription: string
  preCondition: string
  stepsToReproduce: string
  testData: string
  expectedResult: string
  actualResult: string
  status: SheetTestStatus | string
  severity: SheetSeverity
  recommendation: string
  evidence: string
}

export interface SheetUpdateResultData {
  actualResult?: string
  status?: SheetTestStatus
  severity?: SheetSeverity
  recommendation?: string
  evidence?: string
}

export interface SheetAddCaseData {
  id?: string
  prefix?: string
  featureModule?: string
  testDescription?: string
  preCondition?: string
  stepsToReproduce?: string
  testData?: string
  expectedResult?: string
  actualResult?: string
  status?: SheetTestStatus
  severity?: SheetSeverity
  recommendation?: string
  evidence?: string
}

// ============================================================
// Worker -> Nebula Messages
// ============================================================

export interface WorkerReadyMessage {
  type: 'WORKER_READY'
  workerId: string
  tabs: TabInfo[]
}

export interface DomSnapshotMessage {
  type: 'DOM_SNAPSHOT'
  runId: string
  stepId?: string
  tabIndex: number
  url: string
  title: string
  a11yTree: string
  elements?: InteractiveElementRef[]
  screenshotB64?: string
}

export interface UserCommandMessage {
  type: 'USER_COMMAND'
  command: SlashCommandType
  runId?: string
  payload: Record<string, unknown>
}

export interface InterventionResumedMessage {
  type: 'INTERVENTION_RESUMED'
  runId: string
  note: string
  newUrl: string
  tabs: TabInfo[]
  snapshot?: DomSnapshotPayload
}

export interface StepResultMessage {
  type: 'STEP_RESULT'
  runId: string
  stepId: string
  tabIndex: number
  status: 'SUCCESS' | 'ERROR'
  detail: string
  url: string
  tracePath?: string
}

export interface PingMessage {
  type: 'PING'
  ts: number
}

export type WorkerToNebulaMessage =
  | WorkerReadyMessage
  | DomSnapshotMessage
  | UserCommandMessage
  | InterventionResumedMessage
  | StepResultMessage
  | PingMessage

// ============================================================
// Nebula -> Worker Messages
// ============================================================

export interface RunStartedMessage {
  type: 'RUN_STARTED'
  runId: string
  testId?: string
  mode: TestMode
  goal?: string
}

export interface ExecuteActionMessage {
  type: 'EXECUTE_ACTION'
  runId: string
  stepId: string
  tabIndex?: number
  action: ActionType
  target?: string
  value?: string
  assertOp?: AssertOperator
}

export interface RunDeterministicPlanMessage {
  type: 'RUN_DETERMINISTIC_PLAN'
  runId: string
  testId?: string
  steps: Array<Omit<ExecuteActionMessage, 'type' | 'runId'>>
}

export interface VerificationStatusMessage {
  type: 'VERIFICATION_STATUS'
  runId: string
  stepId?: string
  passed: boolean
  checkedCriteria: string
  retryCount: number
}

export interface RequestInterventionMessage {
  type: 'REQUEST_INTERVENTION'
  runId: string
  stepId?: string
  reason: InterventionReason
}

export interface LogStreamMessage {
  type: 'LOG_STREAM'
  runId?: string
  level: LogLevel
  message: string
}

export interface RunCompleteMessage {
  type: 'RUN_COMPLETE'
  runId: string
  verdict: RunVerdict
  sheetSynced: boolean
  summary?: string
}

export interface PongMessage {
  type: 'PONG'
  ts: number
}

export type NebulaToWorkerMessage =
  | RunStartedMessage
  | ExecuteActionMessage
  | RunDeterministicPlanMessage
  | VerificationStatusMessage
  | RequestInterventionMessage
  | LogStreamMessage
  | RunCompleteMessage
  | PongMessage

const VALID_INCOMING_TYPES = new Set([
  'RUN_STARTED',
  'EXECUTE_ACTION',
  'RUN_DETERMINISTIC_PLAN',
  'VERIFICATION_STATUS',
  'REQUEST_INTERVENTION',
  'LOG_STREAM',
  'RUN_COMPLETE',
  'PONG',
])

export function parseNebulaMessage(raw: string): NebulaToWorkerMessage | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') {
      return null
    }
    const candidate = parsed as { type?: unknown }
    if (typeof candidate.type !== 'string' || !VALID_INCOMING_TYPES.has(candidate.type)) {
      return null
    }
    return parsed as NebulaToWorkerMessage
  } catch {
    return null
  }
}

export function serializeWorkerMessage(message: WorkerToNebulaMessage): string {
  return JSON.stringify(message)
}
