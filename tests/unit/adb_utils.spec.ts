import { test } from '@japa/runner'
import {
  SerialQueue,
  adbCandidates,
  buildElementRefs,
  escapeInputText,
  isPng,
  keyCodeFor,
  looksLikeIdleError,
  parseAdbDevices,
  parseAmStart,
  parseBounds,
  parseFocus,
  parseResolveActivity,
  parseUiNodes,
  parseWmSize,
  redactSecrets,
  selectDevice,
  swipeCoords,
} from '#drivers/adb_utils'

const XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.example.app" content-desc="" clickable="false" enabled="true" scrollable="false" password="false" bounds="[0,0][1080,2400]">
    <node index="0" text="Welcome &amp; hello" resource-id="com.example.app:id/title" class="android.widget.TextView" package="com.example.app" content-desc="" clickable="false" enabled="true" scrollable="false" password="false" bounds="[100,200][500,300]" />
    <node index="1" text="" resource-id="com.example.app:id/email" class="android.widget.EditText" package="com.example.app" content-desc="Email" clickable="true" enabled="true" scrollable="false" password="false" bounds="[100,400][980,520]" />
    <node index="2" text="&#8226;&#8226;&#8226;" resource-id="com.example.app:id/password" class="android.widget.EditText" package="com.example.app" content-desc="" clickable="true" enabled="true" scrollable="false" password="true" bounds="[100,560][980,680]" />
    <node index="3" text="Log in" resource-id="com.example.app:id/login" class="android.widget.Button" package="com.example.app" content-desc="" clickable="true" enabled="true" scrollable="false" password="false" bounds="[100,720][980,840]" />
    <node index="4" text="" resource-id="" class="android.view.View" package="com.example.app" content-desc="" clickable="false" enabled="true" scrollable="false" password="false" bounds="[0,0][0,0]" />
  </node>
</hierarchy>`

test.group('adb devices parser', () => {
  test('single device', ({ assert }) => {
    const d = parseAdbDevices(
      'List of devices attached\nR58M123ABC\tdevice usb:1-1 product:x model:SM_G991B\n\n'
    )
    assert.lengthOf(d, 1)
    assert.equal(d[0].serial, 'R58M123ABC')
    assert.equal(d[0].state, 'device')
    assert.deepEqual(selectDevice(d), { ok: true, serial: 'R58M123ABC' })
  })

  test('multiple devices need an explicit serial', ({ assert }) => {
    const d = parseAdbDevices('List of devices attached\nAAA\tdevice\nBBB\tdevice\n')
    const pick = selectDevice(d)
    assert.isFalse(pick.ok)
    if (!pick.ok) {
      assert.equal(pick.reason, 'multiple')
      assert.include(pick.message, 'AAA')
      assert.include(pick.message, '--device')
    }
    assert.deepEqual(selectDevice(d, 'BBB'), { ok: true, serial: 'BBB' })
  })

  test('unauthorized gives the unlock-and-allow instructions', ({ assert }) => {
    const d = parseAdbDevices('List of devices attached\nAAA\tunauthorized\n')
    const pick = selectDevice(d)
    assert.isFalse(pick.ok)
    if (!pick.ok) {
      assert.equal(pick.reason, 'unauthorized')
      assert.include(pick.message, 'Allow')
    }
  })

  test('offline device', ({ assert }) => {
    const pick = selectDevice(parseAdbDevices('List of devices attached\nAAA\toffline\n'))
    assert.isFalse(pick.ok)
    if (!pick.ok) assert.equal(pick.reason, 'offline')
  })

  test('empty list and daemon noise', ({ assert }) => {
    const d = parseAdbDevices(
      '* daemon not running; starting now at tcp:5037\n* daemon started successfully\nList of devices attached\n\n'
    )
    assert.deepEqual(d, [])
    const pick = selectDevice(d)
    assert.isFalse(pick.ok)
    if (!pick.ok) assert.equal(pick.reason, 'none')
  })

  test('unknown serial is reported with what is attached', ({ assert }) => {
    const pick = selectDevice(parseAdbDevices('List of devices attached\nAAA\tdevice\n'), 'ZZZ')
    assert.isFalse(pick.ok)
    if (!pick.ok) assert.include(pick.message, 'AAA (device)')
  })

  test('adb path candidates keep the documented order', ({ assert }) => {
    const win = adbCandidates(
      { ADB_PATH: 'C:\\x\\adb.exe', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' },
      'win32'
    )
    assert.equal(win[0], 'C:\\x\\adb.exe')
    assert.equal(win[1], 'adb.exe')
    assert.include(win[2], 'platform-tools')
    const mac = adbCandidates({ ANDROID_HOME: '/sdk' }, 'darwin')
    assert.deepEqual(mac, ['adb', '/sdk/platform-tools/adb'])
  })
})

test.group('uiautomator parser', () => {
  test('bounds centre and size', ({ assert }) => {
    assert.deepEqual(parseBounds('[100,200][500,300]'), {
      x1: 100,
      y1: 200,
      x2: 500,
      y2: 300,
      cx: 300,
      cy: 250,
      w: 400,
      h: 100,
    })
    assert.isNull(parseBounds('nonsense'))
  })

  test('builds e1, e2, ... refs from meaningful nodes only', ({ assert }) => {
    const els = buildElementRefs(parseUiNodes(XML))
    assert.deepEqual(
      els.map((e) => e.ref),
      ['e1', 'e2', 'e3', 'e4']
    )
    assert.equal(els[0].label, 'Welcome & hello')
    assert.equal(els[1].role, 'textbox')
    assert.equal(els[1].label, 'Email')
    assert.equal(els[3].label, 'Log in')
    assert.isTrue(els[3].interactive)
    assert.equal(els[3].bounds?.cx, 540)
    assert.equal(els[3].bounds?.cy, 780)
  })

  test('password field is marked sensitive and its content hidden', ({ assert }) => {
    const els = buildElementRefs(parseUiNodes(XML))
    const pw = els[2]
    assert.isTrue(pw.sensitive)
    assert.equal(pw.label, '[SENSITIVE:textbox]')
  })

  test('search boxes (AutoCompleteTextView) are textboxes, found on a real Samsung phone', ({
    assert,
  }) => {
    const xml =
      '<hierarchy><node text="Search" resource-id="x:id/search_src_text" class="android.widget.AutoCompleteTextView" package="x" content-desc="" clickable="false" enabled="true" scrollable="false" password="false" bounds="[52,1486][591,1535]" /></hierarchy>'
    const els = buildElementRefs(parseUiNodes(xml))
    assert.equal(els[0].role, 'textbox')
    assert.isTrue(els[0].interactive)
  })

  test('idle-state failure is recognised', ({ assert }) => {
    assert.isTrue(looksLikeIdleError('ERROR: could not get idle state.'))
    assert.isFalse(looksLikeIdleError('<?xml?><hierarchy rotation="0"></hierarchy>'))
  })
})

test.group('input text escaping', () => {
  test('spaces become %s and the argument is single-quoted for the phone shell', ({ assert }) => {
    const r = escapeInputText('hello big world')
    assert.isTrue(r.ok)
    if (r.ok) assert.equal(r.remote, "input text 'hello%sbig%sworld'")
  })

  test('shell metacharacters stay literal inside the quotes', ({ assert }) => {
    const nasty = 'a&b|c;d(e)<f>g$h`i\\j"k'
    const r = escapeInputText(nasty)
    assert.isTrue(r.ok)
    if (r.ok) assert.equal(r.remote, `input text '${nasty}'`)
  })

  test('single quotes are closed, escaped and reopened', ({ assert }) => {
    const r = escapeInputText("it's ok")
    assert.isTrue(r.ok)
    if (r.ok) assert.equal(r.remote, "input text 'it'\\''s%sok'")
  })

  test('non-ASCII and newlines are refused, never silently dropped', ({ assert }) => {
    for (const bad of ['caf\u00e9', '\u4f60\u597d', 'emoji \ud83d\ude00', 'line1\nline2']) {
      const r = escapeInputText(bad)
      assert.isFalse(r.ok)
      if (!r.ok) assert.include(r.error, 'non-ASCII')
    }
    assert.isFalse(escapeInputText('').ok)
  })

  test('a literal %s is flagged because input text would turn it into a space', ({ assert }) => {
    const r = escapeInputText('100%sure')
    assert.isTrue(r.ok)
    if (r.ok) assert.isString(r.warning)
  })
})

test.group('am / pm / dumpsys parsers', () => {
  test('resolve-activity takes the last package/activity line', ({ assert }) => {
    const out =
      'priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=true\ncom.example.app/.ui.SplashActivity\n'
    assert.equal(parseResolveActivity(out), 'com.example.app/.ui.SplashActivity')
    assert.isNull(parseResolveActivity('No activity found'))
  })

  test('am start -W success and failure', ({ assert }) => {
    const ok = parseAmStart(
      'Starting: Intent { cmp=com.example.app/.Main }\nStatus: ok\nLaunchState: COLD\nActivity: com.example.app/.Main\nTotalTime: 812\nWaitTime: 820\nComplete'
    )
    assert.isTrue(ok.ok)
    assert.equal(ok.activity, 'com.example.app/.Main')
    const bad = parseAmStart(
      'Starting: Intent { ... }\nError: Activity class {com.example.app/.Nope} does not exist.'
    )
    assert.isFalse(bad.ok)
    assert.include(bad.error ?? '', 'does not exist')
  })

  test('dumpsys focus on several output shapes', ({ assert }) => {
    assert.equal(
      parseFocus(
        '  mCurrentFocus=Window{4b3e1a2 u0 com.example.app/com.example.app.MainActivity}\n'
      ),
      'com.example.app/com.example.app.MainActivity'
    )
    assert.equal(
      parseFocus('  mFocusedApp=ActivityRecord{1a2b3c u0 com.example.app/.Main t12}\n'),
      'com.example.app/.Main'
    )
    assert.equal(
      parseFocus(
        '  mCurrentFocus=Window{9f u0 com.android.systemui/com.android.systemui.recents.RecentsActivity}'
      ),
      'com.android.systemui/com.android.systemui.recents.RecentsActivity'
    )
    assert.isNull(parseFocus('mCurrentFocus=null'))
  })

  test('wm size prefers the override', ({ assert }) => {
    assert.deepEqual(parseWmSize('Physical size: 1080x2400\nOverride size: 720x1600'), {
      width: 720,
      height: 1600,
    })
    assert.deepEqual(parseWmSize('Physical size: 1080x2400'), { width: 1080, height: 2400 })
  })

  test('key names map to key codes', ({ assert }) => {
    assert.equal(keyCodeFor('enter'), 66)
    assert.equal(keyCodeFor('Tab'), 61)
    assert.equal(keyCodeFor('backspace'), 67)
    assert.equal(keyCodeFor('escape'), 111)
    assert.equal(keyCodeFor('wakeup'), 224)
    assert.equal(keyCodeFor('82'), 82)
    assert.isNull(keyCodeFor('nonsense'))
  })

  test('swipe geometry is derived from the screen size', ({ assert }) => {
    const c = swipeCoords({ width: 1000, height: 2000 }, 'down')
    assert.deepEqual(c, { x1: 500, y1: 1500, x2: 500, y2: 500 })
  })
})

test.group('binary + secrets', () => {
  test('PNG magic header validation', ({ assert }) => {
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from('data'),
    ])
    assert.isTrue(isPng(png))
    assert.isFalse(isPng(Buffer.from('not a png at all')))
    // CRLF-corrupted PNG (what Windows text mode would produce)
    assert.isFalse(isPng(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0d, 0x0a, 0x1a, 0x0a])))
  })

  test('secrets are redacted from log text', ({ assert }) => {
    const out = redactSecrets('typed Hunter2! into field; again Hunter2!', ['Hunter2!'])
    assert.notInclude(out, 'Hunter2!')
    assert.include(out, '[REDACTED]')
  })
})

test.group('serial queue', () => {
  test('jobs run strictly one after another', async ({ assert }) => {
    const q = new SerialQueue()
    let running = 0
    let maxRunning = 0
    const order: number[] = []
    const job = (n: number, ms: number) => async () => {
      running += 1
      maxRunning = Math.max(maxRunning, running)
      await new Promise((r) => setTimeout(r, ms))
      order.push(n)
      running -= 1
      return n
    }
    const results = await Promise.all([q.run(job(1, 30)), q.run(job(2, 5)), q.run(job(3, 15))])
    assert.deepEqual(results, [1, 2, 3])
    assert.deepEqual(order, [1, 2, 3])
    assert.equal(maxRunning, 1)
  })

  test('a failing job does not block the queue', async ({ assert }) => {
    const q = new SerialQueue()
    const failing = q.run(async () => {
      throw new Error('boom')
    })
    const next = q.run(async () => 'ok')
    await failing.catch(() => {})
    assert.equal(await next, 'ok')
  })
})
