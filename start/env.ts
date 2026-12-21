/*
|--------------------------------------------------------------------------
| Environment variables service
|--------------------------------------------------------------------------
|
| The `Env.create` method creates an instance of the Env service. The
| service validates the environment variables and also cast values
| to JavaScript data types.
|
*/

import { Env } from '@adonisjs/core/env'

export default await Env.create(new URL('../', import.meta.url), {
  NODE_ENV: Env.schema.enum(['development', 'production', 'test'] as const),
  PORT: Env.schema.number(),
  APP_KEY: Env.schema.string(),
  HOST: Env.schema.string({ format: 'host' }),
  LOG_LEVEL: Env.schema.string(),

  // Korah settings (optional at boot; overridable via `node ace run:qa` flags)
  QA_BRAIN_MODE: Env.schema.enum.optional(['nebula', 'agy', 'claude'] as const),
  QA_AGY_PORT: Env.schema.number.optional(),
  QA_BRIDGE_PORT: Env.schema.number.optional(),
  QA_CDP_PORT: Env.schema.number.optional(),
  QA_NEBULA_URL: Env.schema.string.optional(),
  QA_NEBULA_TOKEN: Env.schema.string.optional(),
  QA_WORKER_ID: Env.schema.string.optional(),
  QA_SHEET_WEBAPP_URL: Env.schema.string.optional(),
  QA_SHEET_SECRET: Env.schema.string.optional(),
  QA_SHEET_TOKEN: Env.schema.string.optional(),
  QA_DETERMINISTIC_SCREENSHOTS: Env.schema.boolean.optional(),

  // Platform selection and Android (ADB) settings. Mobile keys are only required when
  // KORAH_PLATFORM=mobile (checked at run time, not at boot).
  KORAH_PLATFORM: Env.schema.string.optional(),
  APP_PACKAGE: Env.schema.string.optional(),
  APP_APK_PATH: Env.schema.string.optional(),
  ANDROID_SERIAL: Env.schema.string.optional(),
  ADB_PATH: Env.schema.string.optional(),
  ANDROID_AVD: Env.schema.string.optional(),
  ANDROID_AUTO_START_EMULATOR: Env.schema.boolean.optional(),
  RESET_APP_BEFORE_CASE: Env.schema.boolean.optional(),
  KEEP_SCREEN_AWAKE: Env.schema.boolean.optional(),
  MOBILE_DOMAIN_ALLOWLIST: Env.schema.string.optional(),
  QA_REDACT_VALUES: Env.schema.string.optional(),
  CREDENTIALS_FILE: Env.schema.string.optional(),
  CHROME_PATH: Env.schema.string.optional(),

  // Evidence uploads (failure screenshots -> imgbb URL in the Sheet's Evidence column)
  IMGBB_API_KEY: Env.schema.string.optional(),
  IMGBB_EXPIRATION_SECONDS: Env.schema.number.optional(),
})
