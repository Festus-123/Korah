import { chromium, type Browser } from 'playwright'

/**
 * Renders the evidence HTML to a JPEG in a private headless browser. Used on
 * mobile runs, where no Chrome debugging session exists to borrow a tab from.
 * Prefers the installed Google Chrome, then Playwright's bundled Chromium.
 */
export class HeadlessHtmlRenderer {
  private browser: Browser | null = null

  async render(html: string, width = 1600): Promise<Buffer> {
    const browser = await this.launch()
    const page = await browser.newPage({ viewport: { width, height: 900 } })
    try {
      await page.setContent(html, { waitUntil: 'load' })
      return await page.screenshot({ type: 'jpeg', quality: 85, fullPage: true })
    } finally {
      await page.close().catch(() => {})
    }
  }

  private async launch(): Promise<Browser> {
    if (this.browser?.isConnected()) {
      return this.browser
    }
    try {
      this.browser = await chromium.launch({ channel: 'chrome', headless: true })
    } catch {
      this.browser = await chromium.launch({ headless: true })
    }
    return this.browser
  }

  async close(): Promise<void> {
    await this.browser?.close().catch(() => {})
    this.browser = null
  }
}
