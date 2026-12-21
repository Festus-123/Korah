/**
 * Pure helpers for the Android (ADB) driver. Nothing here touches a device or
 * the file system, so every function is unit-testable.
 */

import os from 'node:os'
import path from 'node:path'
import type { ElementBounds, ObservedElement } from '#drivers/types'

// ---------------------------------------------------------------------------
// adb binary resolution
// ---------------------------------------------------------------------------

export function adbCandidates(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string[] {
  const list: string[] = []
  if (env.ADB_PATH && env.ADB_PATH.trim()) {
    list.push(env.ADB_PATH.trim())
  }
  list.push(platform === 'win32' ? 'adb.exe' : 'adb')
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local')
    list.push(path.win32.join(local, 'Android', 'Sdk', 'platform-tools', 'adb.exe'))
  } else {
    const home = env.ANDROID_HOME ?? env.ANDROID_SDK_ROOT
    if (home) {
      list.push(path.posix.join(home, 'platform-tools', 'adb'))
    }
  }
  return list
}

// ---------------------------------------------------------------------------
// adb devices
// ---------------------------------------------------------------------------

export type DeviceState = 'device' | 'unauthorized' | 'offline' | 'other'

export interface AdbDevice {
  serial: string
  state: DeviceState
  detail: string
}

export function parseAdbDevices(output: string): AdbDevice[] {
  const devices: AdbDevice[] = []
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('List of devices') || line.startsWith('*')) {
      continue
    }
    const match = /^(\S+)\s+(\S+)(?:\s+(.*))?$/.exec(line)
    if (!match) {
      continue
    }
    const [, serial, rawState, detail = ''] = match
    const state: DeviceState =
      rawState === 'device' || rawState === 'unauthorized' || rawState === 'offline'
        ? rawState
        : 'other'
    devices.push({ serial, state, detail })
  }
  return devices
}

export type DeviceSelection =
  | { ok: true; serial: string }
  | {
      ok: false
      reason: 'none' | 'multiple' | 'unauthorized' | 'offline' | 'not_found'
      message: string
    }

export function selectDevice(devices: AdbDevice[], wanted?: string): DeviceSelection {
  const want = wanted?.trim()
  if (want) {
    const hit = devices.find((d) => d.serial === want)
    if (!hit) {
      const list = devices.map((d) => `${d.serial} (${d.state})`).join(', ') || 'none attached'
      return {
        ok: false,
        reason: 'not_found',
        message: `Device "${want}" not found. Attached: ${list}.`,
      }
    }
    return stateCheck(hit)
  }
  if (devices.length === 0) {
    return { ok: false, reason: 'none', message: 'No Android device attached.' }
  }
  const ready = devices.filter((d) => d.state === 'device')
  if (devices.length > 1 && ready.length !== 1) {
    const list = devices.map((d) => `${d.serial} (${d.state})`).join(', ')
    return {
      ok: false,
      reason: 'multiple',
      message: `Several devices attached (${list}). Choose one with --device <serial> or ANDROID_SERIAL.`,
    }
  }
  return stateCheck(ready[0] ?? devices[0])
}

function stateCheck(device: AdbDevice): DeviceSelection {
  if (device.state === 'unauthorized') {
    return {
      ok: false,
      reason: 'unauthorized',
      message: `Device ${device.serial} is unauthorized. Unlock the phone and tap "Allow" on the "Allow USB debugging?" prompt (tick "Always allow from this computer").`,
    }
  }
  if (device.state === 'offline' || device.state === 'other') {
    return {
      ok: false,
      reason: 'offline',
      message: `Device ${device.serial} is ${device.state === 'other' ? 'not ready' : 'offline'}. Reconnect the cable, set USB mode to file transfer, then run "adb kill-server".`,
    }
  }
  return { ok: true, serial: device.serial }
}

// ---------------------------------------------------------------------------
// uiautomator XML -> element refs
// ---------------------------------------------------------------------------

export function parseBounds(raw: string): ElementBounds | null {
  const m = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(raw.trim())
  if (!m) {
    return null
  }
  const [x1, y1, x2, y2] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])]
  return {
    x1,
    y1,
    x2,
    y2,
    cx: Math.round((x1 + x2) / 2),
    cy: Math.round((y1 + y2) / 2),
    w: x2 - x1,
    h: y2 - y1,
  }
}

function decodeXml(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(Number.parseInt(n, 16)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

export interface UiNode {
  text: string
  contentDesc: string
  resourceId: string
  className: string
  packageName: string
  clickable: boolean
  enabled: boolean
  checked: boolean
  checkable: boolean
  scrollable: boolean
  password: boolean
  focused: boolean
  bounds: ElementBounds | null
}

export function parseUiNodes(xml: string): UiNode[] {
  const nodes: UiNode[] = []
  const tagRe = /<node\b([^>]*?)\/?>/g
  let tag: RegExpExecArray | null
  while ((tag = tagRe.exec(xml)) !== null) {
    const attrs: Record<string, string> = {}
    const attrRe = /([\w:-]+)="([^"]*)"/g
    let a: RegExpExecArray | null
    while ((a = attrRe.exec(tag[1])) !== null) {
      attrs[a[1]] = decodeXml(a[2])
    }
    nodes.push({
      text: attrs.text ?? '',
      contentDesc: attrs['content-desc'] ?? '',
      resourceId: attrs['resource-id'] ?? '',
      className: attrs.class ?? '',
      packageName: attrs.package ?? '',
      clickable: attrs.clickable === 'true',
      enabled: attrs.enabled !== 'false',
      checked: attrs.checked === 'true',
      checkable: attrs.checkable === 'true',
      scrollable: attrs.scrollable === 'true',
      password: attrs.password === 'true',
      focused: attrs.focused === 'true',
      bounds: attrs.bounds ? parseBounds(attrs.bounds) : null,
    })
  }
  return nodes
}

const SENSITIVE_LABEL_RE =
  /\b(password|passwd|passcode|pin|otp|2fa|mfa|totp|cvv|cvc|card[_ -]?number|secret|token|api[_-]?key)\b/i

function roleOf(node: UiNode): string {
  const cls = node.className.split('.').pop() ?? ''
  if (EDITABLE_CLASS_RE.test(cls)) return 'textbox'
  if (/Button/i.test(cls)) return 'button'
  if (/CheckBox|Switch|ToggleButton|RadioButton/i.test(cls))
    return node.className.includes('Radio') ? 'radio' : 'checkbox'
  if (/Image/i.test(cls)) return 'image'
  if (/TextView/i.test(cls)) return 'text'
  if (/RecyclerView|ListView|ScrollView|ViewPager/i.test(cls)) return 'list'
  return cls ? cls.replace(/View$/, '').toLowerCase() || 'view' : 'view'
}

/** Text-entry widgets: EditText, AutoCompleteTextView (search boxes), TextInputEditText. */
const EDITABLE_CLASS_RE = /EditText|AutoCompleteTextView/i

export interface BuildRefsOptions {
  maxElements?: number
  /** Only keep nodes belonging to this package (system UI ignored). Optional. */
  keepPackage?: string
}

/** Keep meaningful nodes and number them `e1`, `e2`, ... */
export function buildElementRefs(
  nodes: UiNode[],
  options: BuildRefsOptions = {}
): ObservedElement[] {
  const max = options.maxElements ?? 200
  const out: ObservedElement[] = []
  for (const node of nodes) {
    if (!node.bounds || node.bounds.w <= 0 || node.bounds.h <= 0) continue
    if (options.keepPackage && node.packageName && node.packageName !== options.keepPackage)
      continue
    const label = (node.text || node.contentDesc || '').trim()
    const interactive =
      node.clickable || node.checkable || node.scrollable || EDITABLE_CLASS_RE.test(node.className)
    if (!label && !interactive && !node.resourceId) continue
    if (!label && !interactive) continue
    const sensitive =
      node.password || SENSITIVE_LABEL_RE.test(label) || SENSITIVE_LABEL_RE.test(node.resourceId)
    out.push({
      ref: `e${out.length + 1}`,
      role: roleOf(node),
      label: sensitive && node.password ? '[SENSITIVE:textbox]' : label.slice(0, 120),
      interactive,
      bounds: node.bounds,
      locator: node.resourceId || undefined,
      sensitive: sensitive || undefined,
    })
    if (out.length >= max) break
  }
  return out
}

export function elementsToText(elements: ObservedElement[]): string {
  return elements
    .map((el) => {
      const flags = [el.interactive ? 'tappable' : '', el.sensitive ? 'sensitive' : '']
        .filter(Boolean)
        .join(',')
      const id = el.locator ? ` id=${el.locator.split('/').pop()}` : ''
      return `[${el.ref}] ${el.role} "${el.label}"${id}${flags ? ` (${flags})` : ''}`
    })
    .join('\n')
}

export function looksLikeIdleError(output: string): boolean {
  return /could not get idle state|ERROR:/i.test(output) && !/<hierarchy/.test(output)
}

// ---------------------------------------------------------------------------
// input text escaping
// ---------------------------------------------------------------------------

export type EscapeResult =
  { ok: true; remote: string; warning?: string } | { ok: false; error: string }

/**
 * Build the single remote shell argument for `adb shell input text`.
 * `execFile` skips the host shell, but adb joins its arguments and hands them to
 * the phone's `sh -c`, so the text must be quoted once for that layer.
 * Spaces become `%s` (what `input text` expects); everything else is protected by
 * single quotes with embedded quotes rewritten as `'\''`.
 */
export function escapeInputText(value: string): EscapeResult {
  if (value.length === 0) {
    return { ok: false, error: 'Nothing to type (empty value).' }
  }
  if (/[^\x20-\x7e]/.test(value)) {
    return {
      ok: false,
      error:
        'Value contains non-ASCII or control characters (including newlines). `adb shell input text` silently drops these, so Korah refuses to type it. Use ASCII test data or enter this value manually.',
    }
  }
  let warning: string | undefined
  if (/%s/i.test(value)) {
    warning =
      'Value contains the literal sequence "%s", which `input text` turns into a space. Check the field content.'
  }
  const quoted = value.replace(/ /g, '%s').replace(/'/g, `'\\''`)
  return { ok: true, remote: `input text '${quoted}'`, warning }
}

// ---------------------------------------------------------------------------
// Output parsers for am / pm / dumpsys
// ---------------------------------------------------------------------------

/** Last non-empty `package/activity` line from `cmd package resolve-activity --brief`. */
export function parseResolveActivity(output: string): string | null {
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (/^[\w.]+\/[\w.$]+$/.test(lines[i])) {
      return lines[i]
    }
  }
  return null
}

export interface AmStartResult {
  ok: boolean
  activity?: string
  status?: string
  error?: string
}

export function parseAmStart(output: string): AmStartResult {
  const error = /^Error:.*$/m.exec(output)?.[0] ?? /Exception.*$/m.exec(output)?.[0]
  const activity = /^Activity:\s*(\S+)/m.exec(output)?.[1]
  const status = /^Status:\s*(\S+)/m.exec(output)?.[1]
  const warning = /^Warning:.*$/m.exec(output)?.[0]
  if (error) {
    return { ok: false, error: error.trim(), activity, status }
  }
  if (/Status:\s*(timeout|null)/i.test(output) && !activity) {
    return { ok: false, error: warning ?? 'App launch timed out.', status }
  }
  return { ok: true, activity, status: status ?? 'ok' }
}

/** Foreground `package/Activity` from `dumpsys window`, tolerant of OEM differences. */
export function parseFocus(output: string): string | null {
  const patterns = [
    /mCurrentFocus=Window\{[^}]*?\s+u\d+\s+([\w.]+\/[\w.$]+)\}/,
    /mCurrentFocus=Window\{[^}]*?\s([\w.]+\/[\w.$]+)\}/,
    /mFocusedApp=.*?\s([\w.]+\/[\w.$]+)\s/,
    /mFocusedApp=.*?\s([\w.]+\/[\w.$]+)\}/,
    /topResumedActivity=.*?\s([\w.]+\/[\w.$]+)\s/,
  ]
  for (const re of patterns) {
    const m = re.exec(output)
    if (m) {
      return m[1]
    }
  }
  return null
}

export function parseWmSize(output: string): { width: number; height: number } | null {
  const override = /Override size:\s*(\d+)x(\d+)/.exec(output)
  const physical = /Physical size:\s*(\d+)x(\d+)/.exec(output)
  const m = override ?? physical
  return m ? { width: Number(m[1]), height: Number(m[2]) } : null
}

export function packageOf(screenId: string): string {
  return screenId.split('/')[0] ?? ''
}

// ---------------------------------------------------------------------------
// Keys, PNG, secrets
// ---------------------------------------------------------------------------

const KEY_CODES: Record<string, number> = {
  enter: 66,
  return: 66,
  tab: 61,
  backspace: 67,
  del: 67,
  delete: 67,
  escape: 111,
  esc: 111,
  wakeup: 224,
  back: 4,
  home: 3,
  menu: 82,
  search: 84,
  space: 62,
  up: 19,
  down: 20,
  left: 21,
  right: 22,
}

export function keyCodeFor(key: string): number | null {
  const k = key.trim().toLowerCase()
  if (/^\d+$/.test(k)) return Number(k)
  return KEY_CODES[k] ?? null
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export function isPng(buf: Buffer): boolean {
  return buf.length > PNG_MAGIC.length && buf.subarray(0, 8).equals(PNG_MAGIC)
}

export const SCREENSHOT_MAX_BUFFER = 64 * 1024 * 1024

export function redactSecrets(text: string, secrets: Iterable<string>): string {
  let out = text
  for (const secret of secrets) {
    if (secret && secret.length >= 3) {
      out = out.split(secret).join('[REDACTED]')
    }
  }
  return out
}

export function swipeCoords(
  size: { width: number; height: number },
  direction: 'up' | 'down' | 'left' | 'right'
): { x1: number; y1: number; x2: number; y2: number } {
  const { width: w, height: h } = size
  const cx = Math.round(w / 2)
  const cy = Math.round(h / 2)
  // Direction = the way the content moves on screen is opposite of the finger,
  // so "down" scrolls the list down (finger moves up), matching Playwright intent.
  switch (direction) {
    case 'down':
      return { x1: cx, y1: Math.round(h * 0.75), x2: cx, y2: Math.round(h * 0.25) }
    case 'up':
      return { x1: cx, y1: Math.round(h * 0.25), x2: cx, y2: Math.round(h * 0.75) }
    case 'left':
      return { x1: Math.round(w * 0.8), y1: cy, x2: Math.round(w * 0.2), y2: cy }
    case 'right':
      return { x1: Math.round(w * 0.2), y1: cy, x2: Math.round(w * 0.8), y2: cy }
  }
}

// ---------------------------------------------------------------------------
// Per-serial command queue
// ---------------------------------------------------------------------------

/** Runs async jobs strictly one after another. */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve()

  run<T>(job: () => Promise<T>): Promise<T> {
    const result = this.tail.then(job, job)
    this.tail = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }
}

const queues = new Map<string, SerialQueue>()

export function queueFor(serial: string): SerialQueue {
  let q = queues.get(serial)
  if (!q) {
    q = new SerialQueue()
    queues.set(serial, q)
  }
  return q
}
