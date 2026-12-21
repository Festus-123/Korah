import path from 'node:path'
import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import env from '#start/env'
import { ActionLoggerService } from '#services/action_logger'
import { AgyBridgeService, type LocalBrainMode } from '#services/agy_bridge_service'
import { AndroidAdbDriver } from '#drivers/android_adb_driver'
import { DriverBrowserAdapter, DriverExecutionEngine } from '#drivers/driver_ports'
import { HeadlessHtmlRenderer } from '#drivers/html_renderer'
import { MailinatorHelper } from '#services/mail_helper'
import { CredentialsLog } from '#services/credentials_log'
import type { BrowserPort, EnginePort, Platform } from '#drivers/types'
import { CdpBrowserService, getChromeLaunchCommand } from '#services/cdp_browser_service'
import {
  buildMobileConfig,
  formatMobileRequirements,
  formatPreflight,
  resolvePlatform,
} from '#services/platform_config'
import { runSetupWizard } from '#services/setup_wizard'
import { CliReplService, HELP_TEXT, type ParsedSlashCommand } from '#services/cli_repl_service'
import { EvidenceUploaderService } from '#services/evidence_uploader_service'
import { ExecutionEngineService } from '#services/execution_engine_service'
import { NebulaWsService } from '#services/nebula_ws_service'
import { SheetsClientService } from '#services/sheets_client_service'
import type { NebulaToWorkerMessage } from '#types/protocol'

export default class RunQa extends BaseCommand {
  static commandName = 'run:qa'
  static description =
    'Start the interactive local Korah CLI and bridge (desktop Chrome CDP or Android over ADB)'

  static options: CommandOptions = {
    startApp: true,
    staysAlive: true,
  }

  @flags.number({ description: 'Chrome remote debugging port (default: 9222)' })
  declare cdpPort?: number

  @flags.string({
    description: 'Target platform: "desktop" (Chrome CDP) or "mobile" (Android ADB)',
  })
  declare platform?: string

  @flags.string({
    description: 'Android device serial for --platform mobile (overrides ANDROID_SERIAL)',
  })
  declare device?: string

  @flags.boolean({
    description: 'Ask the setup questions (desktop vs mobile) and save them to .env',
  })
  declare setup?: boolean

  @flags.string({ description: 'Nebula Render WebSocket endpoint URL (wss://.../qa-worker)' })
  declare nebulaUrl?: string

  @flags.string({ description: 'Nebula API bearer token' })
  declare token?: string

  @flags.string({ description: 'Google Apps Script Web App URL for sheet sync' })
  declare sheetUrl?: string

  @flags.boolean({ description: 'Immediately attach to Chrome CDP and Nebula WS on boot' })
  declare autoConnect?: boolean

  @flags.boolean({
    description: 'Disable screenshots during DETERMINISTIC runs to save LLM tokens',
  })
  declare noDeterministicScreenshots?: boolean

  @flags.string({
    description: 'Brain mode: "nebula" (Render WS), "agy" (local Agy), or "claude" (Claude Code)',
  })
  declare brain?: string

  @flags.number({ description: 'Localhost HTTP port for Agy/Claude bridge (default: 3344)' })
  declare bridgePort?: number

  @flags.number({ description: 'Alias for --bridge-port' })
  declare agyPort?: number

  private browser!: BrowserPort
  private repl!: CliReplService
  private engine!: EnginePort
  private platformName: Platform = 'desktop'
  private androidDriver: AndroidAdbDriver | null = null
  private renderer: HeadlessHtmlRenderer | null = null
  private mailHelper?: MailinatorHelper
  private credentialsLog?: CredentialsLog
  private mobileEngine: DriverExecutionEngine | null = null
  private nebula!: NebulaWsService
  private sheets!: SheetsClientService
  private actionLog!: ActionLoggerService
  private agyBridge: AgyBridgeService | null = null
  private resolvedCdpPort = 9222
  private brainMode: 'nebula' | LocalBrainMode = 'nebula'
  private resolvedBridgePort = 3344
  private deterministicScreenshots = true
  private activeSheetTab?: string
  private wsMessageQueue: Promise<void> = Promise.resolve()
  private cleaningUp = false

  async run(): Promise<void> {
    if (this.setup && process.stdin.isTTY) {
      const picked = await runSetupWizard(
        new URL('../.env', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
      )
      this.platform = this.platform ?? picked.platform
      if (picked.appPackage) process.env.APP_PACKAGE = picked.appPackage
    }
    const resolved = resolvePlatform({ flag: this.platform, envValue: env.get('KORAH_PLATFORM') })
    if (!resolved.ok) {
      this.logger.error(resolved.error)
      this.exitCode = 1
      return
    }
    this.platformName = resolved.platform
    const isMobile = this.platformName === 'mobile'

    this.resolvedCdpPort = this.cdpPort ?? env.get('QA_CDP_PORT') ?? 9222
    const rawBrain = (this.brain ?? env.get('QA_BRAIN_MODE') ?? 'nebula').trim().toLowerCase()
    this.brainMode = rawBrain === 'agy' || rawBrain === 'claude' ? rawBrain : 'nebula'
    this.resolvedBridgePort =
      this.bridgePort ?? this.agyPort ?? env.get('QA_BRIDGE_PORT') ?? env.get('QA_AGY_PORT') ?? 3344
    const wsUrl = (this.nebulaUrl ?? env.get('QA_NEBULA_URL') ?? '').trim()
    const token = (this.token ?? env.get('QA_NEBULA_TOKEN') ?? '').trim()
    const workerId = (env.get('QA_WORKER_ID') ?? 'local-korah').trim()
    const sheetWebAppUrl = (this.sheetUrl ?? env.get('QA_SHEET_WEBAPP_URL') ?? '').trim()
    const sheetSecret = (env.get('QA_SHEET_SECRET') ?? env.get('QA_SHEET_TOKEN') ?? '').trim()
    this.deterministicScreenshots = this.noDeterministicScreenshots
      ? false
      : (env.get('QA_DETERMINISTIC_SCREENSHOTS') ?? true)

    let mobileConfig: ReturnType<typeof buildMobileConfig> | null = null
    if (isMobile) {
      if (this.brainMode === 'nebula') {
        this.logger.error(
          '--platform mobile needs a local brain. Run with --brain claude (or QA_BRAIN_MODE=claude / agy).'
        )
        this.exitCode = 1
        return
      }
      mobileConfig = buildMobileConfig(
        {
          appPackage: process.env.APP_PACKAGE ?? env.get('APP_PACKAGE'),
          apkPath: env.get('APP_APK_PATH'),
          serial: env.get('ANDROID_SERIAL'),
          adbPath: env.get('ADB_PATH'),
          avd: env.get('ANDROID_AVD'),
          autoStartEmulator: env.get('ANDROID_AUTO_START_EMULATOR'),
          resetAppBeforeCase: env.get('RESET_APP_BEFORE_CASE'),
          keepScreenAwake: env.get('KEEP_SCREEN_AWAKE'),
          allowlist: env.get('MOBILE_DOMAIN_ALLOWLIST'),
        },
        this.device
      )
      if (!mobileConfig.ok) {
        this.logger.error(mobileConfig.error)
        this.logger.info(formatMobileRequirements())
        this.exitCode = 1
        return
      }
    }

    this.browser = isMobile
      ? this.createMobileStack(mobileConfig!, workerId)
      : new CdpBrowserService()
    this.repl = new CliReplService('korah> ')
    this.sheets = new SheetsClientService({ webAppUrl: sheetWebAppUrl, token: sheetSecret })
    this.actionLog = new ActionLoggerService()
    this.actionLog.record({
      direction: 'SYS',
      event: 'WORKER_BOOT',
      detail: {
        brainMode: this.brainMode,
        cdpPort: this.resolvedCdpPort,
        bridgePort: this.resolvedBridgePort,
        wsUrl: this.brainMode === 'nebula' ? wsUrl : undefined,
        workerId,
      },
    })

    this.nebula = new NebulaWsService({
      wsUrl,
      token,
      workerId,
      onMessage: (message) => {
        this.wsMessageQueue = this.wsMessageQueue
          .then(async () => {
            this.actionLog.record({
              direction: 'IN',
              event: message.type,
              runId: 'runId' in message ? message.runId : undefined,
              stepId: 'stepId' in message ? message.stepId : undefined,
              detail: message,
            })
            await this.handleNebulaMessage(message)
          })
          .catch((error: unknown) => {
            const msg = error instanceof Error ? error.message : String(error)
            this.actionLog.record({
              direction: 'SYS',
              event: 'WS_HANDLER_ERROR',
              detail: { type: message.type, error: msg },
            })
            this.repl.log('ERROR', `Worker failed handling ${message.type}: ${msg}`)
          })
      },
      onStatusChange: (connected, reason) => {
        this.actionLog.record({
          direction: 'SYS',
          event: connected ? 'WS_CONNECTED' : 'WS_CLOSED',
          detail: reason ?? 'ok',
        })
        if (connected) {
          this.repl.log('INFO', `Connected to Nebula WS (${wsUrl})`)
        } else {
          this.repl.log('WARN', `Nebula WS closed (${reason ?? 'unknown'})`)
        }
      },
      onLog: (level, message) => {
        this.actionLog.record({ direction: 'SYS', event: `WS_${level}`, detail: message })
        this.repl.log(level, message)
      },
    })

    this.engine = isMobile
      ? this.mobileEngine!
      : new ExecutionEngineService(
          this.browser as CdpBrowserService,
          {
            onStepResult: (result) => {
              this.actionLog.record({
                direction: 'OUT',
                event: 'STEP_RESULT',
                runId: result.runId,
                stepId: result.stepId,
                detail: result,
              })
              this.repl.log(
                result.status === 'SUCCESS' ? 'INFO' : 'ERROR',
                `[${result.stepId}] ${result.status}: ${result.detail}`
              )
              this.nebula.send(result)
            },
            onSnapshot: (snapshot, runId, stepId) => {
              const msg = {
                type: 'DOM_SNAPSHOT' as const,
                runId,
                stepId,
                tabIndex: snapshot.tabIndex,
                url: snapshot.url,
                title: snapshot.title,
                a11yTree: snapshot.a11yTree,
                elements: snapshot.elements,
                screenshotB64: snapshot.screenshotB64,
              }
              this.actionLog.record({
                direction: 'OUT',
                event: 'DOM_SNAPSHOT',
                runId,
                stepId,
                detail: msg,
              })
              this.nebula.send(msg)
            },
            onLog: (level, message) => {
              this.actionLog.record({ direction: 'BROWSER', event: level, detail: message })
              this.repl.log(level, message)
            },
          },
          { deterministicScreenshots: this.deterministicScreenshots }
        )

    this.agyBridge = new AgyBridgeService({
      brainMode: this.brainMode === 'claude' ? 'claude' : 'agy',
      port: this.resolvedBridgePort,
      cdpPort: this.resolvedCdpPort,
      platform: this.platformName,
      mail: this.mailHelper,
      credentials: this.credentialsLog,
      browser: this.browser,
      engine: this.engine,
      sheets: this.sheets,
      actionLog: this.actionLog,
      evidence: new EvidenceUploaderService({
        apiKey: env.get('IMGBB_API_KEY'),
        expirationSeconds: env.get('IMGBB_EXPIRATION_SECONDS'),
      }),
      onLog: (level, message) => this.repl.log(level, message),
    })

    this.repl.printPlain(
      isMobile
        ? '=== Korah (Android phone over USB / ADB) ==='
        : '=== Korah (Local Chrome CDP Hands) ==='
    )
    this.repl.printPlain(`Platform           : ${this.platformName.toUpperCase()}`)
    this.repl.printPlain(`Brain mode         : ${this.brainMode.toUpperCase()}`)
    if (isMobile) {
      this.repl.printPlain(formatMobileRequirements())
    } else {
      this.repl.printPlain(`Chrome launch command: ${getChromeLaunchCommand(this.resolvedCdpPort)}`)
    }
    this.repl.printPlain(`Action log file    : ${this.actionLog.textLogPath}`)
    this.repl.printPlain(
      `Evidence upload    : ${env.get('IMGBB_API_KEY') ? 'imgbb (failures only)' : 'disabled (set IMGBB_API_KEY)'}`
    )
    this.repl.printPlain('Type /help for available commands.\n')

    if (this.autoConnect) {
      await this.connectAll()
    }

    const onSignal = () => {
      void this.shutdown()
    }
    process.once('SIGINT', onSignal)
    process.once('SIGTERM', onSignal)

    await this.repl.start((cmd) => this.handleSlashCommand(cmd))
    await this.shutdown()
  }

  private async connectAll(): Promise<void> {
    if (this.platformName === 'mobile') {
      try {
        await this.browser.connect()
        this.repl.printPlain(formatPreflight(this.androidDriver?.preflight ?? []))
        this.repl.log(
          'INFO',
          `Attached to Android device ${this.androidDriver?.deviceSerial ?? ''}`
        )
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        this.repl.printPlain(formatPreflight(this.androidDriver?.preflight ?? []))
        this.repl.log('ERROR', `Android connect failed: ${msg}`)
        this.repl.printPlain(formatMobileRequirements())
      }
    } else {
      try {
        const tabs = await this.browser.connect(this.resolvedCdpPort)
        this.repl.log(
          'INFO',
          `Attached to Chrome CDP on port ${this.resolvedCdpPort} (${tabs.length} tab(s))`
        )
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        this.repl.log('ERROR', `Chrome CDP connect failed on port ${this.resolvedCdpPort}: ${msg}`)
      }
    }

    if (this.brainMode === 'agy' || this.brainMode === 'claude') {
      if (this.agyBridge && !this.agyBridge.isRunning) {
        try {
          const bridgeUrl = await this.agyBridge.start()
          const label = this.brainMode === 'claude' ? 'Claude Code' : 'Agy'
          this.repl.log('INFO', `${label} local control bridge listening at ${bridgeUrl}`)
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error)
          this.repl.log('ERROR', `Could not start local bridge: ${msg}`)
        }
      }
      return
    }

    if (this.nebula) {
      try {
        const tabs = this.browser.isConnected ? await this.browser.listTabs() : []
        await this.nebula.connect({
          type: 'WORKER_READY',
          workerId: (env.get('QA_WORKER_ID') ?? 'local-korah').trim(),
          tabs,
        })
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        this.repl.log('WARN', `Nebula WS not connected yet: ${msg}`)
      }
    }
  }

  private async handleNebulaMessage(message: NebulaToWorkerMessage): Promise<void> {
    switch (message.type) {
      case 'LOG_STREAM':
        this.repl.log(message.level, message.message)
        break
      case 'RUN_STARTED': {
        await this.engine.startRun(message.runId, message.mode, message.testId)
        this.repl.log(
          'AGENT',
          `Run ${message.runId} started (${message.mode}${message.testId ? `: ${message.testId}` : ''})`
        )
        if (this.browser.isConnected) {
          const snapshot = await this.browser.captureSnapshot(undefined, {
            includeScreenshot: this.engine.shouldIncludeScreenshot(message.mode),
          })
          const snapMsg = {
            type: 'DOM_SNAPSHOT' as const,
            runId: message.runId,
            tabIndex: snapshot.tabIndex,
            url: snapshot.url,
            title: snapshot.title,
            a11yTree: snapshot.a11yTree,
            elements: snapshot.elements,
            screenshotB64: snapshot.screenshotB64,
          }
          this.actionLog.record({
            direction: 'OUT',
            event: 'DOM_SNAPSHOT',
            runId: message.runId,
            detail: snapMsg,
          })
          this.nebula.send(snapMsg)
        }
        break
      }
      case 'EXECUTE_ACTION':
        await this.engine.executeAction(message)
        break
      case 'RUN_DETERMINISTIC_PLAN':
        await this.engine.executePlan(message)
        break
      case 'VERIFICATION_STATUS':
        this.repl.log(
          message.passed ? 'INFO' : 'WARN',
          `Verification ${message.passed ? 'PASSED' : 'FAILED'} (retry ${message.retryCount}): ${message.checkedCriteria}`
        )
        break
      case 'REQUEST_INTERVENTION':
        this.engine.pause(message.reason)
        break
      case 'RUN_COMPLETE': {
        const tracePath = await this.engine.finishRun(message.runId, message.verdict)
        this.repl.log(
          message.verdict === 'PASS' ? 'INFO' : 'WARN',
          `Run ${message.runId} finished: ${message.verdict} (sheetSynced=${message.sheetSynced})` +
            (tracePath ? ` | trace: ${tracePath}` : '')
        )
        break
      }
      case 'PONG':
        break
    }
  }

  private async handleSlashCommand(cmd: ParsedSlashCommand): Promise<void> {
    this.actionLog.record({ direction: 'CLI', event: `/${cmd.name}`, detail: cmd })
    switch (cmd.name) {
      case 'invalid':
        this.repl.log('WARN', cmd.error)
        return
      case 'help':
        this.repl.printPlain(HELP_TEXT)
        return
      case 'logs': {
        const lines = await this.actionLog.tail(cmd.lines)
        this.repl.printPlain(`Log file: ${this.actionLog.textLogPath}`)
        this.repl.printPlain(lines.length > 0 ? lines.join('\n') : '(log is empty)')
        return
      }
      case 'connect':
        await this.connectAll()
        return
      case 'status': {
        const tabs = this.browser.isConnected ? await this.browser.listTabs() : []
        const run = this.engine.currentRun
        this.repl.printPlain(
          [
            `Brain Mode : ${this.brainMode.toUpperCase()}`,
            `Platform   : ${this.platformName.toUpperCase()}`,
            this.platformName === 'mobile'
              ? `Android    : ${this.browser.isConnected ? `CONNECTED (${this.androidDriver?.deviceSerial})` : 'DISCONNECTED'}`
              : `Chrome CDP : ${this.browser.isConnected ? `CONNECTED (port ${this.resolvedCdpPort})` : 'DISCONNECTED'}`,
            this.brainMode === 'agy' || this.brainMode === 'claude'
              ? `${this.brainMode === 'claude' ? 'Claude Br.' : 'Agy Bridge'} : ${this.agyBridge?.isRunning ? `LISTENING (${this.agyBridge.baseUrl})` : 'STOPPED'}`
              : `Nebula WS  : ${this.nebula.isConnected ? 'CONNECTED' : 'DISCONNECTED'}`,
            `Sheets App : ${this.sheets.isConfigured ? 'CONFIGURED' : 'NOT CONFIGURED'}`,
            `Open Tabs  : ${tabs.length}`,
            `Det. Shots : ${this.deterministicScreenshots ? 'ENABLED' : 'DISABLED'}`,
            `Active Run : ${run ? `${run.runId} (${run.mode}, paused=${run.paused})` : 'NONE'}`,
          ].join('\n')
        )
        return
      }
      case 'tabs': {
        if (!this.browser.isConnected) {
          this.repl.log('WARN', 'Chrome CDP is not connected. Run /connect first.')
          return
        }
        const tabs = await this.browser.listTabs()
        if (tabs.length === 0) {
          this.repl.printPlain('No open tabs found.')
          return
        }
        const lines = tabs.map(
          (tab) =>
            `  [${tab.tabIndex}]${tab.active ? '*' : ' '} ${tab.title || '(untitled)'} — ${tab.url}`
        )
        this.repl.printPlain(lines.join('\n'))
        return
      }
      case 'doc': {
        if (!this.nebula.isConnected && !(this.nebulaUrl ?? env.get('QA_NEBULA_URL'))) {
          this.repl.log('WARN', 'Nebula URL is not configured.')
          return
        }
        const uploaded = await this.nebula.uploadDocument(cmd.target)
        this.repl.log('INFO', `Document sent to Nebula (docId=${uploaded.docId ?? 'n/a'})`)
        this.nebula.send({
          type: 'USER_COMMAND',
          command: '/doc',
          payload: { target: cmd.target, docId: uploaded.docId },
        })
        return
      }
      case 'sheet': {
        if (cmd.subcommand === 'use') {
          this.activeSheetTab = cmd.tab
          if (this.nebula.isConnected) {
            this.nebula.send({
              type: 'USER_COMMAND',
              command: '/sheet',
              payload: { subcommand: 'use', tab: cmd.tab },
            })
          }
          this.repl.log('INFO', `Active Google Sheet tab set to "${cmd.tab}".`)
          return
        }

        if (cmd.subcommand === 'tabs') {
          if (this.nebula.isConnected) {
            this.nebula.send({
              type: 'USER_COMMAND',
              command: '/sheet',
              payload: { subcommand: 'tabs' },
            })
            return
          }
          if (this.sheets.isConfigured) {
            const tabNames = await this.sheets.listSheetTabs()
            this.repl.printPlain(`Sheet tabs: ${tabNames.join(', ') || '(none)'}`)
            return
          }
          this.repl.log(
            'WARN',
            'Neither Nebula WS nor QA_SHEET_WEBAPP_URL is connected/configured.'
          )
          return
        }

        const targetTab = cmd.tab ?? this.activeSheetTab
        if (this.nebula.isConnected) {
          this.nebula.send({
            type: 'USER_COMMAND',
            command: '/sheet',
            payload: {
              subcommand: 'sync',
              ...(targetTab ? { tab: targetTab } : {}),
              ...(cmd.module ? { module: cmd.module } : {}),
              ...(cmd.all ? { all: cmd.all } : {}),
            },
          })
          this.repl.log(
            'INFO',
            `Requested Nebula to sync rows from sheet tab "${targetTab ?? 'Test_Suite'}".`
          )
          return
        }
        if (this.sheets.isConfigured) {
          const rows = await this.sheets.fetchTestCases({
            all: cmd.all,
            module: cmd.module,
            sheet: targetTab,
          })
          this.repl.log(
            'INFO',
            `Fetched ${rows.length} test case(s) from tab "${targetTab ?? 'Test_Suite'}".`
          )
          return
        }
        this.repl.log('WARN', 'Neither Nebula WS nor QA_SHEET_WEBAPP_URL is connected/configured.')
        return
      }
      case 'run': {
        this.requireNebula()
        const targetTab = cmd.tab ?? this.activeSheetTab
        this.nebula.send({
          type: 'USER_COMMAND',
          command: '/run',
          payload: {
            target: cmd.target,
            ...(targetTab ? { tab: targetTab } : {}),
          },
        })
        this.repl.log('INFO', `Dispatched /run ${cmd.target} to Nebula.`)
        return
      }
      case 'explore': {
        this.requireNebula()
        const tabs = this.browser.isConnected ? await this.browser.listTabs() : []
        const snapshot = this.browser.isConnected
          ? await this.browser.captureSnapshot(cmd.tabIndex, { includeScreenshot: true })
          : undefined

        this.nebula.send({
          type: 'USER_COMMAND',
          command: '/explore',
          payload: {
            goal: cmd.goal,
            tabIndex: cmd.tabIndex ?? this.browser.getActiveTabIndex(),
            tabs,
            snapshot,
          },
        })
        this.repl.log('INFO', `Started exploration goal: "${cmd.goal}"`)
        return
      }
      case 'nebula': {
        this.requireNebula()
        this.nebula.send({
          type: 'USER_COMMAND',
          command: '/nebula',
          runId: this.engine.currentRun?.runId,
          payload: { prompt: cmd.prompt },
        })
        return
      }
      case 'pause': {
        const runId = this.engine.currentRun?.runId
        this.engine.pause('MANUAL_PAUSE')
        if (this.nebula.isConnected) {
          this.nebula.send({
            type: 'USER_COMMAND',
            command: '/pause',
            runId,
            payload: { reason: 'MANUAL_PAUSE' },
          })
        }
        return
      }
      case 'resume': {
        const run = this.engine.currentRun
        const snapshot = await this.engine.resume()
        const tabs = this.browser.isConnected ? await this.browser.listTabs() : []
        if (run && this.nebula.isConnected) {
          this.nebula.send({
            type: 'INTERVENTION_RESUMED',
            runId: run.runId,
            note: cmd.note,
            newUrl: snapshot?.url ?? '',
            tabs,
            snapshot: snapshot ?? undefined,
          })
        }
        this.repl.log('INFO', 'Resumed execution and handed updated browser state back to Nebula.')
        return
      }
      case 'save-case': {
        this.requireNebula()
        const targetTab = cmd.tab ?? this.activeSheetTab
        this.nebula.send({
          type: 'USER_COMMAND',
          command: '/save-case',
          runId: this.engine.currentRun?.runId,
          payload: targetTab ? { tab: targetTab } : {},
        })
        this.repl.log(
          'INFO',
          `Requested Nebula to compile current trace into tab "${targetTab ?? 'Test_Suite'}".`
        )
        return
      }
      case 'abort': {
        const runId = this.engine.currentRun?.runId
        const tracePath = await this.engine.abort()
        if (this.nebula.isConnected) {
          this.nebula.send({
            type: 'USER_COMMAND',
            command: '/abort',
            runId,
            payload: { tracePath },
          })
        }
        this.repl.log(
          'WARN',
          `Aborted current run.${tracePath ? ` Partial trace: ${tracePath}` : ''}`
        )
        return
      }
      case 'exit':
        await this.shutdown()
        return
    }
  }

  private createMobileStack(
    cfg: Extract<ReturnType<typeof buildMobileConfig>, { ok: true }>,
    _workerId: string
  ): BrowserPort {
    const secrets = (env.get('QA_REDACT_VALUES') ?? '')
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean)
    this.androidDriver = new AndroidAdbDriver({
      appPackage: cfg.config.appPackage,
      apkPath: cfg.config.apkPath,
      serial: cfg.config.serial,
      adbPath: cfg.config.adbPath,
      avd: cfg.config.avd,
      autoStartEmulator: cfg.config.autoStartEmulator,
      resetAppBeforeCase: cfg.config.resetAppBeforeCase,
      keepScreenAwake: cfg.config.keepScreenAwake,
      allowedPackages: cfg.config.allowedPackages,
      secrets,
      onLog: (level, message) => this.repl?.log(level, message),
    })
    this.renderer = new HeadlessHtmlRenderer()
    // Mobile runs also need email codes: a dedicated Chrome tab on Mailinator, opened only on demand.
    this.mailHelper = new MailinatorHelper({
      cdpPort: this.resolvedCdpPort,
      onLog: (level, message) => this.repl?.log(level, message),
    })
    this.credentialsLog = new CredentialsLog(
      path.resolve(env.get('CREDENTIALS_FILE') ?? 'secrets/credentials.md')
    )
    const label = cfg.config.appPackage
    this.mobileEngine = new DriverExecutionEngine(this.androidDriver, label, {
      deterministicScreenshots: this.deterministicScreenshots,
      onLog: (level, message) => this.repl?.log(level, message),
    })
    return new DriverBrowserAdapter(this.androidDriver, label, (html, width) =>
      this.renderer!.render(html, width)
    )
  }

  private requireNebula(): void {
    if (this.brainMode === 'agy' || this.brainMode === 'claude') {
      const label = this.brainMode === 'claude' ? 'Claude Code' : 'Agy'
      throw new Error(
        `Brain mode is set to "${this.brainMode}". Send /run, /explore, or /save-case to ${label} in chat (or switch QA_BRAIN_MODE=nebula in .env).`
      )
    }
    if (!this.nebula.isConnected) {
      throw new Error('Nebula WebSocket is not connected. Run /connect or pass --auto-connect.')
    }
  }

  private async shutdown(): Promise<void> {
    if (this.cleaningUp) {
      return
    }
    this.cleaningUp = true
    this.actionLog.record({ direction: 'SYS', event: 'WORKER_EXIT', detail: 'Shutting down' })
    this.repl.close()
    await this.agyBridge?.stop()
    await this.nebula.disconnect()
    await this.browser.disconnect()
    await this.renderer?.close()
    await this.mailHelper?.close()
    await this.actionLog.flush()
    await this.terminate()
  }
}
