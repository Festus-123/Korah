import type { Platform } from '#drivers/types'

export const PLATFORM_ERROR_HINT = 'Use --platform desktop or --platform mobile.'

export interface PlatformInputs {
  /** `--platform` flag value, if given. */
  flag?: string | null
  /** `KORAH_PLATFORM` from `.env`, if set. */
  envValue?: string | null
}

export type PlatformResolution =
  | { ok: true; platform: Platform; source: 'flag' | 'env' | 'default' }
  | { ok: false; error: string }

function normalize(raw: string): Platform | null {
  const v = raw.trim().toLowerCase()
  return v === 'desktop' || v === 'mobile' ? v : null
}

/**
 * Precedence: `--platform` > `KORAH_PLATFORM` > default `desktop`
 * (so an existing `.env` with no value keeps working unchanged).
 * Invalid values are rejected instead of silently falling back.
 */
export function resolvePlatform(input: PlatformInputs): PlatformResolution {
  if (input.flag !== undefined && input.flag !== null && input.flag.trim() !== '') {
    const p = normalize(input.flag)
    return p
      ? { ok: true, platform: p, source: 'flag' }
      : { ok: false, error: `Invalid --platform "${input.flag}". ${PLATFORM_ERROR_HINT}` }
  }
  if (input.envValue !== undefined && input.envValue !== null && input.envValue.trim() !== '') {
    const p = normalize(input.envValue)
    return p
      ? { ok: true, platform: p, source: 'env' }
      : {
          ok: false,
          error: `Invalid KORAH_PLATFORM "${input.envValue}" in .env. ${PLATFORM_ERROR_HINT}`,
        }
  }
  return { ok: true, platform: 'desktop', source: 'default' }
}

export interface MobileEnv {
  appPackage?: string
  apkPath?: string
  serial?: string
  adbPath?: string
  avd?: string
  autoStartEmulator?: boolean
  resetAppBeforeCase?: boolean
  keepScreenAwake?: boolean
  allowlist?: string
}

export interface MobileConfig {
  appPackage: string
  apkPath?: string
  serial?: string
  adbPath?: string
  avd?: string
  autoStartEmulator: boolean
  resetAppBeforeCase: boolean
  keepScreenAwake: boolean
  allowedPackages: string[]
}

export type MobileConfigResult = { ok: true; config: MobileConfig } | { ok: false; error: string }

/** `--device` beats `ANDROID_SERIAL`. Mobile keys are validated only on mobile. */
export function buildMobileConfig(env: MobileEnv, deviceFlag?: string | null): MobileConfigResult {
  const appPackage = (env.appPackage ?? '').trim()
  if (!appPackage) {
    return {
      ok: false,
      error:
        'APP_PACKAGE is required for --platform mobile (for example com.example.app). Set it in korah/.env. Find it with: adb shell pm list packages | findstr <name>',
    }
  }
  if (!/^[A-Za-z][\w]*(\.[A-Za-z][\w]*)+$/.test(appPackage)) {
    return {
      ok: false,
      error: `APP_PACKAGE "${appPackage}" does not look like an Android package name.`,
    }
  }
  const clean = (v?: string) => (v && v.trim() ? v.trim() : undefined)
  return {
    ok: true,
    config: {
      appPackage,
      apkPath: clean(env.apkPath),
      serial: clean(deviceFlag ?? undefined) ?? clean(env.serial),
      adbPath: clean(env.adbPath),
      avd: clean(env.avd),
      autoStartEmulator: env.autoStartEmulator ?? false,
      resetAppBeforeCase: env.resetAppBeforeCase ?? false,
      keepScreenAwake: env.keepScreenAwake ?? true,
      allowedPackages: (env.allowlist ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    },
  }
}

export const MOBILE_REQUIREMENTS = [
  'Developer options enabled (Settings > About phone > tap Build number 7 times).',
  'USB debugging on (Settings > Developer options).',
  'USB mode set to file transfer / data (not "charge only"), data-capable cable.',
  'Computer authorised: unlock the phone and accept "Allow USB debugging?" (tick "Always allow").',
  'Xiaomi/Redmi/POCO only: also enable "USB debugging (Security settings)" and "Install via USB".',
  'Screen unlocked and awake during the run (PIN/fingerprint needs the human).',
  'The app under test installed (or set APP_APK_PATH so Korah installs it).',
] as const

export function formatMobileRequirements(): string {
  return [
    'Phone requirements for --platform mobile:',
    ...MOBILE_REQUIREMENTS.map((r, i) => `  ${i + 1}. ${r}`),
  ].join('\n')
}

export function formatPreflight(
  items: Array<{ ok: boolean; label: string; hint?: string }>
): string {
  const lines = ['Korah mobile preflight']
  for (const item of items) {
    lines.push(`  [${item.ok ? 'x' : ' '}] ${item.label}`)
    if (!item.ok && item.hint) {
      lines.push(...item.hint.split('\n').map((l) => `        ${l}`))
    }
  }
  return lines.join('\n')
}
