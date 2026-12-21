import { test } from '@japa/runner'
import { buildMobileConfig, resolvePlatform } from '#services/platform_config'
import { upsertEnv } from '#services/setup_wizard'

test.group('Platform selection', () => {
  test('flag beats .env value', ({ assert }) => {
    const r = resolvePlatform({ flag: 'mobile', envValue: 'desktop' })
    assert.deepEqual(r, { ok: true, platform: 'mobile', source: 'flag' })
  })

  test('.env value is used when there is no flag', ({ assert }) => {
    const r = resolvePlatform({ flag: undefined, envValue: 'Mobile' })
    assert.deepEqual(r, { ok: true, platform: 'mobile', source: 'env' })
  })

  test('defaults to desktop so existing .env files keep working', ({ assert }) => {
    assert.deepEqual(resolvePlatform({}), { ok: true, platform: 'desktop', source: 'default' })
    assert.deepEqual(resolvePlatform({ flag: '', envValue: '  ' }), {
      ok: true,
      platform: 'desktop',
      source: 'default',
    })
  })

  test('rejects invalid values instead of silently falling back', ({ assert }) => {
    const bad = resolvePlatform({ flag: 'ios' })
    assert.isFalse(bad.ok)
    if (!bad.ok) assert.include(bad.error, 'Invalid --platform "ios"')
    const badEnv = resolvePlatform({ envValue: 'tablet' })
    assert.isFalse(badEnv.ok)
    if (!badEnv.ok) assert.include(badEnv.error, 'KORAH_PLATFORM')
  })

  test('an invalid flag is an error even when .env is valid', ({ assert }) => {
    assert.isFalse(resolvePlatform({ flag: 'phone', envValue: 'desktop' }).ok)
  })
})

test.group('Mobile config', () => {
  test('APP_PACKAGE is required for mobile', ({ assert }) => {
    const r = buildMobileConfig({})
    assert.isFalse(r.ok)
    if (!r.ok) assert.include(r.error, 'APP_PACKAGE')
  })

  test('rejects things that are not package names', ({ assert }) => {
    assert.isFalse(buildMobileConfig({ appPackage: 'my app' }).ok)
    assert.isFalse(buildMobileConfig({ appPackage: 'nodots' }).ok)
  })

  test('--device overrides ANDROID_SERIAL and defaults are safe', ({ assert }) => {
    const r = buildMobileConfig(
      { appPackage: 'com.example.app', serial: 'ENVSERIAL' },
      'FLAGSERIAL'
    )
    assert.isTrue(r.ok)
    if (r.ok) {
      assert.equal(r.config.serial, 'FLAGSERIAL')
      assert.isFalse(r.config.resetAppBeforeCase)
      assert.isFalse(r.config.autoStartEmulator)
      assert.isTrue(r.config.keepScreenAwake)
    }
    const envOnly = buildMobileConfig({ appPackage: 'com.example.app', serial: 'ENVSERIAL' })
    if (envOnly.ok) assert.equal(envOnly.config.serial, 'ENVSERIAL')
  })

  test('parses the domain allowlist', ({ assert }) => {
    const r = buildMobileConfig({ appPackage: 'com.example.app', allowlist: 'com.a.b, com.c.d ,' })
    if (r.ok) assert.deepEqual(r.config.allowedPackages, ['com.a.b', 'com.c.d'])
  })
})

test.group('.env upsert', () => {
  test('updates an existing key and appends a missing one without touching comments', ({
    assert,
  }) => {
    const out = upsertEnv('# keep\nKORAH_PLATFORM=desktop\nPORT=3333\n', {
      KORAH_PLATFORM: 'mobile',
      APP_PACKAGE: 'com.example.app',
    })
    assert.include(out, '# keep')
    assert.include(out, 'KORAH_PLATFORM=mobile')
    assert.notInclude(out, 'KORAH_PLATFORM=desktop')
    assert.include(out, 'PORT=3333')
    assert.include(out, 'APP_PACKAGE=com.example.app')
  })
})
