import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import readline from 'node:readline/promises'
import type { Platform } from '#drivers/types'

/** Set or add `KEY=value` lines, keeping every other line (and comments) untouched. */
export function upsertEnv(content: string, updates: Record<string, string>): string {
  let out = content
  const eol = out.includes('\r\n') ? '\r\n' : '\n'
  for (const [key, value] of Object.entries(updates)) {
    const re = new RegExp(`^${key}=.*$`, 'm')
    if (re.test(out)) {
      out = out.replace(re, `${key}=${value}`)
    } else {
      out = `${out}${out.length && !out.endsWith('\n') ? eol : ''}${key}=${value}${eol}`
    }
  }
  return out
}

export async function runSetupWizard(envPath: string): Promise<{
  platform: Platform
  appPackage?: string
}> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  try {
    console.log('\nKorah setup: what are you testing?')
    console.log('  1) Desktop Web Browser (Chrome)')
    console.log('  2) Native Mobile App (Android, USB phone)')
    let platform: Platform = 'desktop'
    for (;;) {
      const raw = await rl.question('Choose 1 or 2 [1]: ')
      const answer = raw.trim()
      if (answer === '' || answer === '1') break
      if (answer === '2') {
        platform = 'mobile'
        break
      }
      console.log('Please type 1 or 2.')
    }
    const updates: Record<string, string> = { KORAH_PLATFORM: platform }
    let appPackage: string | undefined
    if (platform === 'mobile') {
      const rawPkg = await rl.question('Android package name (e.g. com.example.app): ')
      appPackage = rawPkg.trim()
      if (appPackage) updates.APP_PACKAGE = appPackage
    }
    const current = existsSync(envPath) ? await readFile(envPath, 'utf8') : ''
    await writeFile(envPath, upsertEnv(current, updates), 'utf8')
    console.log(`Saved to ${envPath}\n`)
    return { platform, appPackage }
  } finally {
    rl.close()
  }
}
