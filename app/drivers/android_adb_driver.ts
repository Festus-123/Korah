import { execFile, execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  type AdbDevice,
  SCREENSHOT_MAX_BUFFER,
  adbCandidates,
  buildElementRefs,
  elementsToText,
  escapeInputText,
  isPng,
  keyCodeFor,
  looksLikeIdleError,
  packageOf,
  parseAdbDevices,
  parseAmStart,
  parseFocus,
  parseResolveActivity,
  parseUiNodes,
  parseWmSize,
  queueFor,
  redactSecrets,
  selectDevice,
  swipeCoords,
} from '#drivers/adb_utils'
import type {
  ActionResult,
  DriverAction,
  GotoResult,
  KorahDriver,
  ObservedElement,
  Observation,
} from '#drivers/types'

// ---------------------------------------------------------------------------
// Process runner (swappable in tests)
// ---------------------------------------------------------------------------

export interface RunOptions {
  timeoutMs?: number
  /** Return raw bytes (screenshots) instead of text. */
  binary?: boolean
}

export interface AdbRunner {
  /** Run `adb <args>`. Resolves with stdout; rejects with an Error carrying stderr. */
  run(adbPath: string, args: string[], options?: RunOptions): Promise<Buffer>
}

export class ExecFileRunner implements AdbRunner {
  run(adbPath: string, args: string[], options: RunOptions = {}): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      execFile(
        adbPath,
        args,
        {
          encoding: 'buffer',
          timeout: options.timeoutMs ?? 15_000,
          maxBuffer: SCREENSHOT_MAX_BUFFER,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          if (error) {
            const err = new Error(
              `${error.message}${stderr && stderr.length ? ` | ${stderr.toString('utf8').trim()}` : ''}`
            )
            ;(err as Error & { code?: unknown }).code = (error as NodeJS.ErrnoException).code
            reject(err)
            return
          }
          resolve(stdout)
        }
      )
    })
  }
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------

export interface AndroidDriverOptions {
  appPackage: string
  apkPath?: string
  serial?: string
  adbPath?: string
  avd?: string
  autoStartEmulator?: boolean
  resetAppBeforeCase?: boolean
  keepScreenAwake?: boolean
  /** Extra packages the app may legitimately open (comma list from MOBILE_DOMAIN_ALLOWLIST). */
  allowedPackages?: string[]
  /** Literal values that must never appear in logs (test-account credentials). */
  secrets?: string[]
  runner?: AdbRunner
  onLog?: (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void
  env?: NodeJS.ProcessEnv
}

export interface PreflightItem {
  ok: boolean
  label: string
  hint?: string
}

const DUMP_PATH = '/data/local/tmp/ui_dump.xml'
const ANIMATION_KEYS = [
  'window_animation_scale',
  'transition_animation_scale',
  'animator_duration_scale',
]
const MAX_WAIT_MS = 30_000

export class AndroidAdbDriver implements KorahDriver {
  readonly platform = 'mobile' as const
  readonly preflight: PreflightItem[] = []

  private readonly runner: AdbRunner
  private adbPath = 'adb'
  private serial = ''
  private refs = new Map<string, ObservedElement>()
  private screenSize: { width: number; height: number } | null = null
  private savedSettings = new Map<string, string>()
  private settingsChanged = false
  private connected = false
  private lastScreenId = ''
  private readonly secrets: Set<string>
  private exitHook: (() => void) | null = null

  constructor(private readonly options: AndroidDriverOptions) {
    this.runner = options.runner ?? new ExecFileRunner()
    this.secrets = new Set(options.secrets ?? [])
  }

  get isConnected(): boolean {
    return this.connected
  }

  get deviceSerial(): string {
    return this.serial
  }

  get packageName(): string {
    return this.options.appPackage
  }

  addSecret(value: string): void {
    if (value) this.secrets.add(value)
  }

  /** Clears stale refs. Called after every action so old coordinates are never tapped. */
  invalidateRefs(): void {
    this.refs.clear()
  }

  hasRef(ref: string): boolean {
    return this.refs.has(ref)
  }

  // ----------------------------------------------------------------- adb I/O

  private async adbRaw(args: string[], opts: RunOptions = {}): Promise<Buffer> {
    const full = this.serial ? ['-s', this.serial, ...args] : args
    const queue = queueFor(this.serial || '__none__')
    return queue.run(async () => {
      try {
        return await this.runner.run(this.adbPath, full, opts)
      } catch (first) {
        // One cautious retry for transient hiccups (device momentarily busy / adb restarting).
        const message = first instanceof Error ? first.message : String(first)
        if (
          /device offline|closed|protocol fault|unexpected EOF|daemon not running/i.test(message)
        ) {
          await new Promise((r) => setTimeout(r, 600))
          return this.runner.run(this.adbPath, full, opts)
        }
        throw first
      }
    })
  }

  private async adb(args: string[], opts: RunOptions = {}): Promise<string> {
    const raw = await this.adbRaw(args, opts)
    return raw.toString('utf8')
  }

  /** `adb shell <one remote command string>`; the string is parsed once by the phone's sh. */
  private shell(remote: string, opts: RunOptions = {}): Promise<string> {
    return this.adb(['shell', remote], opts)
  }

  /** Input commands print permission errors to stdout with exit code 0 on some OEMs. */
  private async input(remote: string): Promise<string> {
    const out = await this.shell(remote)
    if (/SecurityException|INJECT_EVENTS|Operation not permitted/i.test(out)) {
      throw new Error(`Input was rejected by the phone: ${out.trim().split(/\r?\n/)[0]}`)
    }
    return out
  }

  private log(level: 'INFO' | 'WARN' | 'ERROR', message: string): void {
    this.options.onLog?.(level, redactSecrets(message, this.secrets))
  }

  // ------------------------------------------------------------- connect()

  async connect(): Promise<void> {
    this.preflight.length = 0
    this.adbPath = await this.resolveAdb()
    this.pass(`adb found (${this.adbPath})`)

    let devices = parseAdbDevices(await this.runAdbDevices())
    let pick = selectDevice(devices, this.options.serial)

    if (!pick.ok && pick.reason === 'none') {
      const started = await this.maybeStartEmulator()
      if (started) {
        devices = parseAdbDevices(await this.runAdbDevices())
        pick = selectDevice(devices, this.options.serial)
      }
    }

    if (!pick.ok) {
      this.fail('Phone detected over USB', pick.message + this.deviceHelp(pick.reason))
      throw new Error(pick.message)
    }
    this.serial = pick.serial
    this.pass(`Phone detected over USB  serial: ${this.serial}`)
    this.pass('USB debugging authorised')

    await this.checkApp()

    await this.shell('input keyevent 224').catch(() => '')
    await this.shell('wm dismiss-keyguard').catch(() => '')
    this.pass('Screen awake')

    await this.saveAndTuneSettings()
    this.pass('Animations switched off for the run (restored when Korah exits)')

    this.screenSize = parseWmSize(await this.shell('wm size').catch(() => ''))
    this.connected = true
    this.installExitHook()
    this.log(
      'INFO',
      `scrcpy tip: run "scrcpy -s ${this.serial}" in another terminal to mirror the screen for 2FA, CAPTCHA or payments.`
    )
  }

  private pass(label: string): void {
    this.preflight.push({ ok: true, label })
  }

  private fail(label: string, hint: string): void {
    this.preflight.push({ ok: false, label, hint })
  }

  private deviceHelp(reason: string): string {
    switch (reason) {
      case 'none':
        return (
          '\n  1. Enable Developer options (Settings > About phone > tap Build number 7 times).' +
          '\n  2. Turn on USB debugging (Settings > Developer options).' +
          '\n  3. Plug in the phone, set USB mode to file transfer, accept "Allow USB debugging?".' +
          '\n  4. Xiaomi/Redmi/POCO: also enable "USB debugging (Security settings)" and "Install via USB".' +
          '\n  Wireless alternative: "adb pair <ip:port>" then "adb connect <ip:port>".' +
          '\n  Or start an emulator and set ANDROID_AVD / ANDROID_AUTO_START_EMULATOR=true.'
        )
      case 'unauthorized':
        return '\n  Wireless Debugging alternative: "adb pair <ip:port>" then "adb connect <ip:port>".'
      default:
        return ''
    }
  }

  private async resolveAdb(): Promise<string> {
    const env = this.options.env ?? process.env
    const candidates = this.options.adbPath
      ? [this.options.adbPath, ...adbCandidates(env)]
      : adbCandidates(env)
    for (const candidate of candidates) {
      try {
        if (candidate.includes('/') || candidate.includes('\\')) {
          if (!existsSync(candidate)) continue
        }
        await this.runner.run(candidate, ['version'], { timeoutMs: 8_000 })
        return candidate
      } catch {
        // try the next candidate
      }
    }
    const message =
      'adb was not found. Install Android platform-tools (https://developer.android.com/tools/releases/platform-tools), ' +
      'then either add it to PATH or set ADB_PATH in .env. ' +
      `Tried: ${candidates.join(', ')}`
    this.fail('adb found', message)
    throw new Error(message)
  }

  private async runAdbDevices(): Promise<string> {
    const raw = await this.runner.run(this.adbPath, ['devices', '-l'], { timeoutMs: 15_000 })
    return raw.toString('utf8')
  }

  private async maybeStartEmulator(): Promise<boolean> {
    if (!this.options.autoStartEmulator) return false
    const avd = this.options.avd?.trim() || (await this.firstAvd())
    if (!avd) {
      this.log(
        'WARN',
        'ANDROID_AUTO_START_EMULATOR=true but no AVD exists (create one in Android Studio).'
      )
      return false
    }
    this.log('INFO', `No device attached. Booting emulator AVD "${avd}" ...`)
    const emulator = this.emulatorBinary()
    try {
      const child = spawn(emulator, ['-avd', avd], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      })
      child.unref()
    } catch (error) {
      this.log(
        'ERROR',
        `Could not start emulator: ${error instanceof Error ? error.message : error}`
      )
      return false
    }
    const deadline = Date.now() + 180_000
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 3_000))
      const devices = parseAdbDevices(await this.runAdbDevices().catch(() => ''))
      const dev = devices.find((d) => d.state === 'device')
      if (dev) {
        const booted = await this.runner
          .run(this.adbPath, ['-s', dev.serial, 'shell', 'getprop sys.boot_completed'], {
            timeoutMs: 8_000,
          })
          .then((b) => b.toString('utf8').trim())
          .catch(() => '')
        if (booted === '1') return true
      }
    }
    this.log('ERROR', 'Emulator did not finish booting within 3 minutes.')
    return false
  }

  private emulatorBinary(): string {
    const env = this.options.env ?? process.env
    const sdk = env.ANDROID_HOME ?? env.ANDROID_SDK_ROOT
    const exe = process.platform === 'win32' ? 'emulator.exe' : 'emulator'
    if (sdk) {
      const p = `${sdk}/emulator/${exe}`
      if (existsSync(p)) return p
    }
    if (process.platform === 'win32' && env.LOCALAPPDATA) {
      const p = `${env.LOCALAPPDATA}\\Android\\Sdk\\emulator\\${exe}`
      if (existsSync(p)) return p
    }
    return exe
  }

  private async firstAvd(): Promise<string | null> {
    try {
      const out = await this.runner.run(this.emulatorBinary(), ['-list-avds'], {
        timeoutMs: 10_000,
      })
      return (
        out
          .toString('utf8')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)[0] ?? null
      )
    } catch {
      return null
    }
  }

  private async checkApp(): Promise<void> {
    const pkg = this.options.appPackage
    const installed = async () => {
      const out = await this.shell(`pm list packages ${pkg}`).catch(() => '')
      return out.split(/\r?\n/).some((l) => l.trim() === `package:${pkg}`)
    }
    if (await installed()) {
      this.pass(`Target app installed  ${pkg}`)
      return
    }
    if (this.options.apkPath) {
      this.log('INFO', `${pkg} not installed; installing ${this.options.apkPath} ...`)
      await this.adb(['install', '-r', this.options.apkPath], { timeoutMs: 120_000 })
      if (await installed()) {
        this.pass(`Target app installed from APK  ${pkg}`)
        return
      }
    }
    const hint = `Install ${pkg} on the phone, or set APP_APK_PATH in .env so Korah can install it.`
    this.fail('Target app installed', hint)
    throw new Error(`App package ${pkg} is not installed on ${this.serial}. ${hint}`)
  }

  private async saveAndTuneSettings(): Promise<void> {
    const keys: Array<[string, string]> = ANIMATION_KEYS.map((k) => ['global', k])
    if (this.options.keepScreenAwake) keys.push(['global', 'stay_on_while_plugged_in'])
    for (const [ns, key] of keys) {
      const got = await this.shell(`settings get ${ns} ${key}`).catch(() => 'null')
      this.savedSettings.set(key, got.trim())
    }
    for (const key of ANIMATION_KEYS) {
      await this.shell(`settings put global ${key} 0`).catch(() => '')
    }
    if (this.options.keepScreenAwake) {
      await this.shell('settings put global stay_on_while_plugged_in 2').catch(() => '')
    }
    this.settingsChanged = true
  }

  private restoreCommands(): string[] {
    const cmds: string[] = []
    for (const [key, value] of this.savedSettings) {
      cmds.push(
        value === 'null' || value === ''
          ? `settings delete global ${key}`
          : `settings put global ${key} ${value}`
      )
    }
    return cmds
  }

  private installExitHook(): void {
    if (this.exitHook) return
    this.exitHook = () => {
      if (!this.settingsChanged || !this.serial) return
      for (const cmd of this.restoreCommands()) {
        try {
          execFileSync(this.adbPath, ['-s', this.serial, 'shell', cmd], {
            timeout: 5_000,
            windowsHide: true,
          })
        } catch {
          // best effort during process exit
        }
      }
      this.settingsChanged = false
    }
    process.once('exit', this.exitHook)
  }

  // --------------------------------------------------------------- goto()

  async goto(target: string): Promise<GotoResult> {
    const pkg = this.options.appPackage
    const t = (target ?? '').trim()
    try {
      if (this.options.resetAppBeforeCase && (!t || t === pkg)) {
        await this.resetState()
      }
      if (t.includes('://')) {
        const quoted = `'${t.replace(/'/g, `'\\''`)}'`
        const out = await this.shell(
          `am start -W -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d ${quoted} -p ${pkg}`,
          { timeoutMs: 30_000 }
        )
        return this.finishLaunch(out)
      }
      const targetPkg = !t || t === pkg ? pkg : t
      const resolved = parseResolveActivity(
        await this.shell(`cmd package resolve-activity --brief ${targetPkg}`).catch(() => '')
      )
      if (resolved) {
        const out = await this.shell(`am start -W -n ${resolved}`, { timeoutMs: 30_000 })
        return this.finishLaunch(out)
      }
      const out = await this.shell(`monkey -p ${targetPkg} -c android.intent.category.LAUNCHER 1`, {
        timeoutMs: 30_000,
      })
      this.invalidateRefs()
      return {
        ok: !/No activities found/i.test(out),
        location: await this.currentScreen(),
        error: /No activities found/i.test(out)
          ? `No launcher activity for ${targetPkg}`
          : undefined,
      }
    } catch (error) {
      return { ok: false, location: this.lastScreenId, error: this.errText(error) }
    }
  }

  private async finishLaunch(output: string): Promise<GotoResult> {
    this.invalidateRefs()
    const res = parseAmStart(output)
    const location = res.activity ?? (await this.currentScreen())
    if (!res.ok) {
      return { ok: false, location, error: res.error }
    }
    this.lastScreenId = location
    return { ok: true, location }
  }

  async resetState(): Promise<void> {
    await this.shell(`pm clear ${this.options.appPackage}`)
    this.invalidateRefs()
  }

  // ------------------------------------------------------------ observe()

  private async currentScreen(): Promise<string> {
    const out = await this.shell('dumpsys window').catch(() => '')
    const focus = parseFocus(out)
    if (focus) {
      this.lastScreenId = focus
      return focus
    }
    return this.lastScreenId || this.options.appPackage
  }

  async observe(options: { includeScreenshot?: boolean } = {}): Promise<Observation> {
    const screenId = await this.currentScreen()
    let xml = await this.dumpUi()
    if (xml === null) {
      await new Promise((r) => setTimeout(r, 1_200))
      xml = await this.dumpUi()
    }

    let elements: ObservedElement[] = []
    let degraded = false
    let note: string | undefined
    if (xml === null) {
      degraded = true
      note =
        'UI dump failed (screen likely animating: spinner, video, shimmer). Use the screenshot, or wait and observe again.'
    } else {
      elements = buildElementRefs(parseUiNodes(xml))
      if (elements.length === 0) {
        degraded = true
        note =
          'UI dump returned no usable elements (WebView, game or secure screen). Use the screenshot.'
      }
    }

    this.refs = new Map(elements.map((el) => [el.ref, el]))

    let screenshotPng: Buffer | undefined
    if (options.includeScreenshot || degraded) {
      screenshotPng = await this.captureEvidence().catch(() => undefined)
    }

    const pkg = packageOf(screenId)
    const leftApp = Boolean(pkg) && !this.isAllowedPackage(pkg)
    const header = `screen: ${screenId}${leftApp ? `  [WARNING: outside ${this.options.appPackage}]` : ''}`
    const body = degraded ? `(${note})` : elementsToText(elements)
    return {
      screenId,
      title: pkg || undefined,
      elements,
      rawText: `${header}\n${body}`,
      screenshotPng,
      degraded: degraded || undefined,
      note: leftApp
        ? `The app left ${this.options.appPackage} (now ${pkg}). Treat as a boundary warning unless intended.`
        : note,
    }
  }

  private isAllowedPackage(pkg: string): boolean {
    if (pkg === this.options.appPackage) return true
    if (
      /^com\.android\.(systemui|inputmethod)|^com\.google\.android\.inputmethod|^android$/.test(pkg)
    )
      return true
    return (this.options.allowedPackages ?? []).includes(pkg)
  }

  private async dumpUi(): Promise<string | null> {
    try {
      const dumpOut = await this.shell(`uiautomator dump ${DUMP_PATH}`, { timeoutMs: 30_000 })
      if (/ERROR/i.test(dumpOut) && !/dumped to/i.test(dumpOut)) {
        return null
      }
      const xml = await this.shell(`cat ${DUMP_PATH}`, { timeoutMs: 30_000 })
      this.shell(`rm -f ${DUMP_PATH}`).catch(() => '')
      if (looksLikeIdleError(xml) || !/<node\b/.test(xml)) {
        return null
      }
      return xml
    } catch {
      return null
    }
  }

  // --------------------------------------------------------- screenshots

  async captureEvidence(): Promise<Buffer> {
    const png = await this.adbRaw(['exec-out', 'screencap', '-p'], {
      timeoutMs: 30_000,
      binary: true,
    })
    if (!isPng(png)) {
      throw new Error('screencap did not return a PNG (secure screen or device busy).')
    }
    return png
  }

  // ---------------------------------------------------------------- act()

  async act(action: DriverAction): Promise<ActionResult> {
    try {
      const result = await this.dispatch(action)
      return result
    } catch (error) {
      return {
        ok: false,
        detail: 'Action failed',
        error: this.errText(error) + this.oemHint(error),
      }
    } finally {
      this.invalidateRefs()
    }
  }

  private async dispatch(action: DriverAction): Promise<ActionResult> {
    switch (action.type) {
      case 'goto': {
        const res = await this.goto(action.target ?? '')
        return res.ok
          ? { ok: true, detail: `Opened ${res.location}`, screenId: res.location }
          : { ok: false, detail: 'goto failed', screenId: res.location, error: res.error }
      }
      case 'click': {
        const el = this.requireRef(action.target)
        await this.tap(el)
        return { ok: true, detail: `Tapped ${el.ref} "${this.safeLabel(el)}"` }
      }
      case 'fill': {
        const el = this.requireRef(action.target)
        const value = action.value ?? ''
        const typed = escapeInputText(value)
        if (!typed.ok) {
          return { ok: false, detail: `Did not type into ${el.ref}`, error: typed.error }
        }
        await this.tap(el)
        await new Promise((r) => setTimeout(r, 250))
        await this.input(typed.remote)
        if (el.sensitive) this.addSecret(value)
        const shown = el.sensitive ? '[REDACTED]' : redactSecrets(value, this.secrets)
        return {
          ok: true,
          detail: `Typed ${value.length} character(s) into ${el.ref}: ${shown}`,
          warning: typed.warning,
        }
      }
      case 'swipe':
      case 'scroll': {
        const size = await this.size()
        const c = action.coords ?? swipeCoords(size, action.direction ?? 'down')
        const ms = action.coords?.durationMs ?? 350
        await this.input(`input swipe ${c.x1} ${c.y1} ${c.x2} ${c.y2} ${ms}`)
        return { ok: true, detail: `Swiped ${action.direction ?? 'custom'}` }
      }
      case 'back':
        await this.input('input keyevent 4')
        return {
          ok: true,
          detail: 'Pressed Back (if the soft keyboard was open this only closed the keyboard).',
        }
      case 'home':
        await this.input('input keyevent 3')
        return { ok: true, detail: 'Pressed Home' }
      case 'press':
      case 'key': {
        const key = action.value ?? action.target ?? ''
        const code = keyCodeFor(key)
        if (code === null) {
          return {
            ok: false,
            detail: 'Unknown key',
            error: `Unknown key "${key}". Use enter, tab, backspace, escape, wakeup, back, home or a numeric keycode.`,
          }
        }
        await this.input(`input keyevent ${code}`)
        return { ok: true, detail: `Pressed ${key} (${code})` }
      }
      case 'wait': {
        const ms = Math.min(
          Math.max(Number.parseInt(action.value ?? '1000', 10) || 1000, 50),
          MAX_WAIT_MS
        )
        await new Promise((r) => setTimeout(r, ms))
        return { ok: true, detail: `Waited ${ms}ms` }
      }
      case 'assert':
        return this.assertOn(action)
    }
  }

  private requireRef(ref?: string): ObservedElement {
    const key = (ref ?? '')
      .replace(/^\[?ref=/, '')
      .replace(/\]$/, '')
      .trim()
    if (!key) throw new Error('Action requires an element ref such as e3.')
    const el = this.refs.get(key)
    if (!el) {
      throw new Error(
        `Element ${key} is not on the current screen map. Refs are cleared after every action; observe again before acting.`
      )
    }
    if (!el.bounds) throw new Error(`Element ${key} has no on-screen bounds.`)
    return el
  }

  private async tap(el: ObservedElement): Promise<void> {
    const b = el.bounds!
    await this.input(`input tap ${b.cx} ${b.cy}`)
  }

  private safeLabel(el: ObservedElement): string {
    return el.sensitive ? '[SENSITIVE]' : redactSecrets(el.label, this.secrets)
  }

  private async size(): Promise<{ width: number; height: number }> {
    if (!this.screenSize) {
      this.screenSize = parseWmSize(await this.shell('wm size')) ?? { width: 1080, height: 2400 }
    }
    return this.screenSize
  }

  private async assertOn(action: DriverAction): Promise<ActionResult> {
    const op = (action.assertOp ?? 'visible').toLowerCase()
    const expected = action.value ?? action.target ?? ''

    if (op === 'url_equals' || op === 'screen_equals' || op === 'activity_equals') {
      const screen = await this.currentScreen()
      if (screen !== expected && !screen.endsWith(`/${expected}`)) {
        return {
          ok: false,
          detail: 'Assertion failed',
          error: `Expected screen "${expected}" but found "${screen}".`,
        }
      }
      return { ok: true, detail: `Assertion passed: screen is ${screen}`, screenId: screen }
    }
    if (op === 'url_contains' || op === 'screen_contains' || op === 'activity_contains') {
      const screen = await this.currentScreen()
      if (!screen.includes(expected)) {
        return {
          ok: false,
          detail: 'Assertion failed',
          error: `Expected screen "${screen}" to contain "${expected}".`,
        }
      }
      return {
        ok: true,
        detail: `Assertion passed: screen contains "${expected}"`,
        screenId: screen,
      }
    }

    // Element assertions read a fresh tree (refs from the last observe may be stale).
    const obs = await this.observe()
    const keep = new Map(this.refs)
    const match = (t: string): ObservedElement[] => {
      const byRef = keep.get(t)
      if (byRef) return [byRef]
      const needle = t.toLowerCase()
      return obs.elements.filter(
        (e) =>
          e.label.toLowerCase() === needle ||
          e.label.toLowerCase().includes(needle) ||
          e.locator?.endsWith(`/${t}`) === true
      )
    }
    const target = action.target ?? ''
    const found = match(target)

    if (op === 'visible') {
      return found.length > 0
        ? { ok: true, detail: `Assertion passed: "${target}" is visible` }
        : {
            ok: false,
            detail: 'Assertion failed',
            error: `"${target}" is not visible on ${obs.screenId}.${obs.degraded ? ' (UI dump degraded: check the screenshot)' : ''}`,
          }
    }
    if (op === 'hidden') {
      return found.length === 0
        ? { ok: true, detail: `Assertion passed: "${target}" is hidden` }
        : { ok: false, detail: 'Assertion failed', error: `"${target}" is still visible.` }
    }
    if (op === 'count') {
      const want = Number.parseInt(action.value ?? '1', 10)
      return found.length === want
        ? { ok: true, detail: `Assertion passed: count(${target}) == ${want}` }
        : {
            ok: false,
            detail: 'Assertion failed',
            error: `Expected count ${want} for "${target}", got ${found.length}.`,
          }
    }
    if (op === 'equals' || op === 'contains') {
      const el = found[0]
      if (!el) return { ok: false, detail: 'Assertion failed', error: `"${target}" not found.` }
      const text = el.label.trim()
      const needle = action.value ?? ''
      const pass = op === 'equals' ? text === needle : text.includes(needle)
      return pass
        ? { ok: true, detail: `Assertion passed: ${op} "${needle}"` }
        : {
            ok: false,
            detail: 'Assertion failed',
            error: `Expected "${target}" text "${text}" to ${op} "${needle}".`,
          }
    }
    return { ok: false, detail: 'Unsupported assertion', error: `Unsupported assertOp "${op}".` }
  }

  // --------------------------------------------------------------- close()

  async close(): Promise<void> {
    if (this.settingsChanged && this.serial) {
      for (const cmd of this.restoreCommands()) {
        await this.shell(cmd).catch(() => '')
      }
      this.settingsChanged = false
    }
    if (this.exitHook) {
      process.off('exit', this.exitHook)
      this.exitHook = null
    }
    this.connected = false
    this.invalidateRefs()
  }

  // ------------------------------------------------------------ utilities

  private errText(error: unknown): string {
    const msg = error instanceof Error ? error.message : String(error)
    return redactSecrets(msg, this.secrets)
  }

  private oemHint(error: unknown): string {
    const msg = error instanceof Error ? error.message : String(error)
    if (/INJECT_EVENTS|SecurityException|Permission denied/i.test(msg)) {
      return ' | On Xiaomi/Redmi/POCO phones enable Developer options > "USB debugging (Security settings)" so taps and typing are allowed.'
    }
    return ''
  }
}

export type { AdbDevice }
