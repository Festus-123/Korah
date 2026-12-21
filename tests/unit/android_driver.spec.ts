import { test } from '@japa/runner'
import { AndroidAdbDriver, type AdbRunner, type RunOptions } from '#drivers/android_adb_driver'
import { DriverExecutionEngine } from '#drivers/driver_ports'
import { SCREENSHOT_MAX_BUFFER } from '#drivers/adb_utils'
import type { DriverAction } from '#drivers/types'

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('fake-image-body'),
])

const XML = `<hierarchy rotation="0">
<node text="" resource-id="" class="android.widget.FrameLayout" package="com.example.app" content-desc="" clickable="false" enabled="true" scrollable="false" password="false" bounds="[0,0][1080,2400]">
<node text="Email" resource-id="com.example.app:id/email" class="android.widget.EditText" package="com.example.app" content-desc="" clickable="true" enabled="true" scrollable="false" password="false" bounds="[100,400][980,520]" />
<node text="" resource-id="com.example.app:id/password" class="android.widget.EditText" package="com.example.app" content-desc="Password" clickable="true" enabled="true" scrollable="false" password="true" bounds="[100,560][980,680]" />
<node text="Log in" resource-id="com.example.app:id/login" class="android.widget.Button" package="com.example.app" content-desc="" clickable="true" enabled="true" scrollable="false" password="false" bounds="[100,720][980,840]" />
</node></hierarchy>`

interface Call {
  args: string[]
  opts?: RunOptions
}

class FakeRunner implements AdbRunner {
  calls: Call[] = []
  running = 0
  maxRunning = 0
  dumpMode: 'ok' | 'idle-error' = 'ok'
  png: Buffer = PNG
  devicesOut = 'List of devices attached\nSER123\tdevice usb:1\n'
  installed = true
  settings: Record<string, string> = {
    window_animation_scale: '1.0',
    transition_animation_scale: '0.5',
    animator_duration_scale: 'null',
    stay_on_while_plugged_in: '0',
  }

  async run(_adb: string, args: string[], opts?: RunOptions): Promise<Buffer> {
    this.running += 1
    this.maxRunning = Math.max(this.maxRunning, this.running)
    await new Promise((r) => setTimeout(r, 2))
    this.calls.push({ args, opts })
    this.running -= 1
    const line = args.join(' ')
    const remote = args[args.indexOf('shell') + 1] ?? ''
    if (args[0] === 'version') return Buffer.from('Android Debug Bridge version 1.0.41')
    if (args[0] === 'devices') return Buffer.from(this.devicesOut)
    if (line.includes('exec-out screencap')) return this.png
    if (remote.startsWith('pm list packages')) {
      return Buffer.from(this.installed ? 'package:com.example.app\n' : '')
    }
    if (remote.startsWith('settings get')) {
      const key = remote.split(' ')[3]
      return Buffer.from(`${this.settings[key] ?? 'null'}\n`)
    }
    if (remote.startsWith('uiautomator dump')) {
      return Buffer.from(
        this.dumpMode === 'ok'
          ? 'UI hierarchy dumped to: /data/local/tmp/ui_dump.xml'
          : 'ERROR: could not get idle state.'
      )
    }
    if (remote.startsWith('cat /data/local/tmp')) {
      return Buffer.from(
        this.dumpMode === 'ok' ? XML : 'ERROR: null root node returned by UiTestAutomationBridge.'
      )
    }
    if (remote === 'dumpsys window') {
      return Buffer.from(
        '  mCurrentFocus=Window{abc u0 com.example.app/com.example.app.LoginActivity}\n'
      )
    }
    if (remote === 'wm size') return Buffer.from('Physical size: 1080x2400\n')
    if (remote.startsWith('cmd package resolve-activity')) {
      return Buffer.from('priority=0\ncom.example.app/.SplashActivity\n')
    }
    if (remote.startsWith('am start')) {
      return Buffer.from(
        'Starting: Intent\nStatus: ok\nActivity: com.example.app/.SplashActivity\n'
      )
    }
    return Buffer.from('')
  }

  shellCmds(): string[] {
    return this.calls
      .map((c) => c.args[c.args.indexOf('shell') + 1])
      .filter((x): x is string => typeof x === 'string')
  }
}

function makeDriver(
  runner: FakeRunner,
  extra: Partial<ConstructorParameters<typeof AndroidAdbDriver>[0]> = {}
) {
  return new AndroidAdbDriver({
    appPackage: 'com.example.app',
    runner,
    keepScreenAwake: true,
    adbPath: 'adb',
    ...extra,
  })
}

test.group('AndroidAdbDriver preflight', () => {
  test('connects to the single phone, tunes then restores animations', async ({ assert }) => {
    const runner = new FakeRunner()
    const driver = makeDriver(runner)
    await driver.connect()
    assert.equal(driver.deviceSerial, 'SER123')
    assert.isTrue(driver.preflight.every((p) => p.ok))

    const cmds = runner.shellCmds()
    assert.include(cmds, 'settings put global window_animation_scale 0')
    assert.include(cmds, 'settings put global stay_on_while_plugged_in 2')
    assert.include(cmds, 'input keyevent 224')

    await driver.close()
    const after = runner.shellCmds()
    assert.include(after, 'settings put global window_animation_scale 1.0')
    assert.include(after, 'settings put global transition_animation_scale 0.5')
    // a setting that was unset before is deleted again, not forced to a value
    assert.include(after, 'settings delete global animator_duration_scale')
    assert.include(after, 'settings put global stay_on_while_plugged_in 0')
  })

  test('refuses an unauthorized phone with instructions', async ({ assert }) => {
    const runner = new FakeRunner()
    runner.devicesOut = 'List of devices attached\nSER123\tunauthorized\n'
    const driver = makeDriver(runner)
    let message = ''
    await driver.connect().catch((e: Error) => {
      message = e.message
    })
    assert.include(message, 'unauthorized')
    assert.isFalse(driver.preflight.at(-1)?.ok ?? true)
  })

  test('refuses several devices without a serial, accepts one with it', async ({ assert }) => {
    const runner = new FakeRunner()
    runner.devicesOut = 'List of devices attached\nAAA\tdevice\nBBB\tdevice\n'
    let message = ''
    await makeDriver(runner)
      .connect()
      .catch((e: Error) => {
        message = e.message
      })
    assert.include(message, '--device')

    const picked = makeDriver(runner, { serial: 'BBB' })
    await picked.connect()
    assert.equal(picked.deviceSerial, 'BBB')
    await picked.close()
  })

  test('fails clearly when the app is not installed and no APK is given', async ({ assert }) => {
    const runner = new FakeRunner()
    runner.installed = false
    let message = ''
    await makeDriver(runner)
      .connect()
      .catch((e: Error) => {
        message = e.message
      })
    assert.include(message, 'com.example.app')
    assert.include(message, 'not installed')
  })

  test('the app is only cleared when reset is explicitly enabled', async ({ assert }) => {
    const runner = new FakeRunner()
    const plain = makeDriver(runner)
    await plain.connect()
    await plain.goto('')
    assert.isFalse(runner.shellCmds().some((c) => c.startsWith('pm clear')))
    await plain.close()

    const resetting = makeDriver(runner, { resetAppBeforeCase: true })
    await resetting.connect()
    await resetting.goto('')
    assert.isTrue(runner.shellCmds().some((c) => c === 'pm clear com.example.app'))
    await resetting.close()
  })
})

test.group('AndroidAdbDriver navigation', () => {
  test('launches the resolved launcher activity', async ({ assert }) => {
    const runner = new FakeRunner()
    const driver = makeDriver(runner)
    await driver.connect()
    const res = await driver.goto('')
    assert.isTrue(res.ok)
    assert.equal(res.location, 'com.example.app/.SplashActivity')
    assert.include(runner.shellCmds(), 'am start -W -n com.example.app/.SplashActivity')
    await driver.close()
  })

  test('deep links keep & query parameters inside one quoted shell argument', async ({
    assert,
  }) => {
    const runner = new FakeRunner()
    const driver = makeDriver(runner)
    await driver.connect()
    await driver.goto('myapp://item?id=5&ref=home')
    const cmd = runner.shellCmds().find((c) => c.startsWith('am start -W -a')) ?? ''
    assert.include(cmd, "-d 'myapp://item?id=5&ref=home'")
    assert.include(cmd, '-p com.example.app')
    await driver.close()
  })
})

test.group('AndroidAdbDriver observe and act', () => {
  test('observe numbers elements and keeps screenshots off for normal steps', async ({
    assert,
  }) => {
    const runner = new FakeRunner()
    const driver = makeDriver(runner)
    await driver.connect()
    const obs = await driver.observe()
    assert.deepEqual(
      obs.elements.map((e) => e.ref),
      ['e1', 'e2', 'e3']
    )
    assert.equal(obs.screenId, 'com.example.app/com.example.app.LoginActivity')
    assert.isUndefined(obs.screenshotPng)
    assert.isUndefined(obs.degraded)
    assert.include(obs.rawText, '[e3] button "Log in"')
    await driver.close()
  })

  test('refs are cleared after every action so stale coordinates are never tapped', async ({
    assert,
  }) => {
    const runner = new FakeRunner()
    const driver = makeDriver(runner)
    await driver.connect()
    await driver.observe()
    assert.isTrue(driver.hasRef('e3'))

    const first = await driver.act({ type: 'click', target: 'e3' })
    assert.isTrue(first.ok)
    assert.include(runner.shellCmds(), 'input tap 540 780')
    assert.isFalse(driver.hasRef('e3'))

    const tapsBefore = runner.shellCmds().filter((c) => c.startsWith('input tap')).length
    const second = await driver.act({ type: 'click', target: 'e3' })
    assert.isFalse(second.ok)
    assert.include(second.error ?? '', 'observe again')
    assert.equal(runner.shellCmds().filter((c) => c.startsWith('input tap')).length, tapsBefore)
    await driver.close()
  })

  test('fill refuses non-ASCII text and never claims success', async ({ assert }) => {
    const runner = new FakeRunner()
    const driver = makeDriver(runner)
    await driver.connect()
    await driver.observe()
    const res = await driver.act({ type: 'fill', target: 'e1', value: 'caf\u00e9' })
    assert.isFalse(res.ok)
    assert.include(res.error ?? '', 'non-ASCII')
    assert.isFalse(runner.shellCmds().some((c) => c.startsWith('input text')))
    await driver.close()
  })

  test('fill types escaped ASCII and never echoes a password', async ({ assert }) => {
    const runner = new FakeRunner()
    const logs: string[] = []
    const driver = new AndroidAdbDriver({
      appPackage: 'com.example.app',
      runner,
      adbPath: 'adb',
      onLog: (_l, m) => logs.push(m),
    })
    await driver.connect()
    await driver.observe()
    const res = await driver.act({ type: 'fill', target: 'e2', value: "S3cret pass'word" })
    assert.isTrue(res.ok)
    assert.notInclude(res.detail, 'S3cret')
    assert.include(res.detail, '[REDACTED]')
    assert.include(runner.shellCmds(), "input text 'S3cret%spass'\\''word'")
    assert.notInclude(logs.join('\n'), 'S3cret')

    // the typed secret is now known and scrubbed from any later text, too
    await driver.observe()
    const again = await driver.act({ type: 'fill', target: 'e1', value: "x S3cret pass'word x" })
    assert.notInclude(again.detail, 'S3cret')
    await driver.close()
  })

  test('back, home and key presses map to key events', async ({ assert }) => {
    const runner = new FakeRunner()
    const driver = makeDriver(runner)
    await driver.connect()
    await driver.act({ type: 'back' })
    await driver.act({ type: 'home' })
    await driver.act({ type: 'press', value: 'enter' })
    const bad = await driver.act({ type: 'press', value: 'banana' })
    const cmds = runner.shellCmds()
    assert.include(cmds, 'input keyevent 4')
    assert.include(cmds, 'input keyevent 3')
    assert.include(cmds, 'input keyevent 66')
    assert.isFalse(bad.ok)
    await driver.close()
  })

  test('swipe uses the cached screen size', async ({ assert }) => {
    const runner = new FakeRunner()
    const driver = makeDriver(runner)
    await driver.connect()
    await driver.act({ type: 'swipe', direction: 'down' })
    assert.include(runner.shellCmds(), 'input swipe 540 1800 540 600 350')
    assert.equal(runner.shellCmds().filter((c) => c === 'wm size').length, 1)
    await driver.close()
  })

  test('assertions read the live tree and the foreground screen', async ({ assert }) => {
    const runner = new FakeRunner()
    const driver = makeDriver(runner)
    await driver.connect()
    const run = async (action: DriverAction) => {
      const result = await driver.act(action)
      return result.ok
    }
    assert.isTrue(await run({ type: 'assert', target: 'Log in', assertOp: 'visible' }))
    assert.isFalse(await run({ type: 'assert', target: 'Checkout', assertOp: 'visible' }))
    assert.isTrue(await run({ type: 'assert', target: 'Checkout', assertOp: 'hidden' }))
    assert.isTrue(await run({ type: 'assert', value: 'LoginActivity', assertOp: 'url_contains' }))
    assert.isFalse(await run({ type: 'assert', value: 'MainActivity', assertOp: 'url_contains' }))
    assert.isTrue(
      await run({ type: 'assert', target: 'Log in', value: 'Log in', assertOp: 'equals' })
    )
    await driver.close()
  })

  test('a rejected tap points at the Xiaomi security toggle', async ({ assert }) => {
    const runner = new FakeRunner()
    const driver = makeDriver(runner)
    await driver.connect()
    await driver.observe()
    const orig = runner.run.bind(runner)
    runner.run = async (adb, args, opts) => {
      if (args.join(' ').includes('input tap')) {
        return Buffer.from(
          'java.lang.SecurityException: Injecting to another application requires INJECT_EVENTS permission'
        )
      }
      return orig(adb, args, opts)
    }
    const res = await driver.act({ type: 'click', target: 'e3' })
    assert.isFalse(res.ok)
    assert.include(res.error ?? '', 'Security settings')
    await driver.close()
  })
})

test.group('AndroidAdbDriver degraded screens and screenshots', () => {
  test('idle-state dump failure retries once then falls back to a screenshot', async ({
    assert,
  }) => {
    const runner = new FakeRunner()
    const driver = makeDriver(runner)
    await driver.connect()
    runner.dumpMode = 'idle-error'
    const before = runner.shellCmds().filter((c) => c.startsWith('uiautomator dump')).length
    const obs = await driver.observe()
    const dumps = runner.shellCmds().filter((c) => c.startsWith('uiautomator dump')).length - before
    assert.equal(dumps, 2)
    assert.isTrue(obs.degraded)
    assert.isTrue(Buffer.isBuffer(obs.screenshotPng))
    assert.include(obs.rawText, 'screenshot')
    await driver.close()
  })

  test('screenshots use exec-out, binary mode, and validate the PNG', async ({ assert }) => {
    const runner = new FakeRunner()
    const driver = makeDriver(runner)
    await driver.connect()
    const png = await driver.captureEvidence()
    assert.isTrue(png.equals(PNG))
    const shot = runner.calls.find((c) => c.args.includes('exec-out'))
    assert.deepEqual(shot?.args.slice(-3), ['exec-out', 'screencap', '-p'])
    assert.isTrue(shot?.opts?.binary)
    assert.isAtLeast(SCREENSHOT_MAX_BUFFER, 64 * 1024 * 1024)

    runner.png = Buffer.from('\r\nnot a png\r\n')
    let message = ''
    await driver.captureEvidence().catch((e: Error) => {
      message = e.message
    })
    assert.include(message, 'PNG')
    await driver.close()
  })

  test('leaving the app is reported as a boundary warning', async ({ assert }) => {
    const runner = new FakeRunner()
    const orig = runner.run.bind(runner)
    runner.run = async (adb, args, opts) => {
      if (args.join(' ').endsWith('dumpsys window')) {
        return Buffer.from(
          '  mCurrentFocus=Window{1 u0 com.android.chrome/org.chromium.chrome.browser.ChromeTabbedActivity}\n'
        )
      }
      return orig(adb, args, opts)
    }
    const driver = makeDriver(runner)
    await driver.connect()
    const obs = await driver.observe()
    assert.include(obs.rawText, 'WARNING: outside com.example.app')
    assert.include(obs.note ?? '', 'left com.example.app')

    const allowed = makeDriver(runner, { allowedPackages: ['com.android.chrome'] })
    await allowed.connect()
    const ok = await allowed.observe()
    assert.notInclude(ok.rawText, 'WARNING')
    await driver.close()
    await allowed.close()
  })
})

test.group('ADB command serialization', () => {
  test('concurrent driver calls never overlap on one device', async ({ assert }) => {
    const runner = new FakeRunner()
    const driver = makeDriver(runner)
    await driver.connect()
    runner.maxRunning = 0
    await Promise.all([
      driver.observe(),
      driver.act({ type: 'back' }),
      driver.act({ type: 'home' }),
      driver.captureEvidence(),
    ])
    assert.equal(runner.maxRunning, 1)
    await driver.close()
  })
})

test.group('DriverExecutionEngine (mobile bridge adapter)', () => {
  test('runs an action and reports the new screen and snapshot', async ({ assert }) => {
    const runner = new FakeRunner()
    const driver = makeDriver(runner)
    await driver.connect()
    const engine = new DriverExecutionEngine(driver, 'com.example.app', {
      tracesDir: 'traces-test',
    })
    await engine.startRun('r1', 'DETERMINISTIC', 'TC-1')
    await driver.observe()
    const res = await engine.executeAction({
      type: 'EXECUTE_ACTION',
      runId: 'r1',
      stepId: 's1',
      action: 'click',
      target: 'e3',
    })
    assert.equal(res.status, 'SUCCESS')
    assert.include(res.url, 'LoginActivity')
    assert.isNotNull(engine.latestSnapshot)
    assert.equal(engine.latestSnapshot?.elements.length, 3)
    await driver.close()
  })

  test('rejects desktop-only actions with a clear message', async ({ assert }) => {
    const runner = new FakeRunner()
    const driver = makeDriver(runner)
    await driver.connect()
    const engine = new DriverExecutionEngine(driver, 'com.example.app', {
      tracesDir: 'traces-test',
    })
    const res = await engine.executeAction({
      type: 'EXECUTE_ACTION',
      runId: 'r1',
      stepId: 's2',
      action: 'new_tab',
    })
    assert.equal(res.status, 'ERROR')
    assert.include(res.detail, 'not supported on mobile')
    await driver.close()
  })
})
