import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'
import type { DomSnapshotPayload, InteractiveElementRef, TabInfo } from '#types/protocol'
import { isSensitiveFieldLabel, redactAriaSnapshot, redactSensitiveText } from '#services/redaction'

const MAX_A11Y_CHARS = 32_000

export interface SnapshotOptions {
  includeScreenshot?: boolean
  maxA11yChars?: number
}

export function getChromeProfileDir(): string {
  return path.join(os.tmpdir(), 'chrome-qa-profile')
}

export function getChromeLaunchCommand(port = 9222): string {
  const profileDir = getChromeProfileDir()
  if (process.platform === 'win32') {
    return `chrome.exe --remote-debugging-port=${port} --user-data-dir="${profileDir}"`
  }
  return `chrome --remote-debugging-port=${port} --user-data-dir="${profileDir}"`
}

export class CdpBrowserService {
  private browser: Browser | null = null
  private context: BrowserContext | null = null
  private pageIds = new WeakMap<Page, string>()
  private nextPageSeq = 1
  private activePageId: string | null = null
  private tracingActive = false
  private tracingLock: Promise<void> = Promise.resolve()
  private lastElementsByPage = new Map<string, Map<string, InteractiveElementRef>>()

  get isConnected(): boolean {
    return Boolean(this.browser && this.browser.isConnected())
  }

  async connect(port = 9222): Promise<TabInfo[]> {
    if (this.isConnected) {
      return this.listTabs()
    }

    const endpoint = `http://127.0.0.1:${port}`
    this.browser = await chromium.connectOverCDP(endpoint)

    const contexts = this.browser.contexts()
    this.context = contexts[0] ?? (await this.browser.newContext())

    for (const page of this.context.pages()) {
      this.registerPage(page)
    }

    this.context.on('page', (page) => {
      const pageId = this.registerPage(page)
      this.activePageId = pageId
    })

    this.browser.on('disconnected', () => {
      this.browser = null
      this.context = null
      this.activePageId = null
      this.tracingActive = false
      this.lastElementsByPage.clear()
    })

    const pages = this.context.pages()
    if (pages.length > 0 && !this.activePageId) {
      this.activePageId = this.registerPage(pages[0])
    }

    return this.listTabs()
  }

  async disconnect(): Promise<void> {
    if (!this.browser) {
      return
    }
    try {
      await this.browser.close()
    } finally {
      this.browser = null
      this.context = null
      this.activePageId = null
      this.tracingActive = false
      this.lastElementsByPage.clear()
    }
  }

  private registerPage(page: Page): string {
    const existing = this.pageIds.get(page)
    if (existing) {
      return existing
    }
    const pageId = `tab-${this.nextPageSeq++}`
    this.pageIds.set(page, pageId)
    page.on('close', () => {
      this.lastElementsByPage.delete(pageId)
      if (this.activePageId === pageId) {
        const remaining = this.getLivePages()
        this.activePageId = remaining[0] ? this.registerPage(remaining[0]) : null
      }
    })
    return pageId
  }

  private getLivePages(): Page[] {
    if (!this.context) {
      return []
    }
    return this.context.pages().filter((page) => !page.isClosed())
  }

  async listTabs(): Promise<TabInfo[]> {
    const pages = this.getLivePages()
    const tabs: TabInfo[] = []
    for (const [index, page] of pages.entries()) {
      const pageId = this.registerPage(page)
      let title = ''
      try {
        title = await page.title()
      } catch {
        title = ''
      }
      tabs.push({
        tabIndex: index,
        pageId,
        title: redactSensitiveText(title),
        url: page.url(),
        active: pageId === this.activePageId || (this.activePageId === null && index === 0),
      })
    }
    return tabs
  }

  getActiveTabIndex(): number {
    const pages = this.getLivePages()
    if (pages.length === 0) {
      return 0
    }
    const idx = pages.findIndex((page) => this.registerPage(page) === this.activePageId)
    return idx >= 0 ? idx : 0
  }

  getPage(tabIndex?: number): Page {
    const pages = this.getLivePages()
    if (pages.length === 0) {
      throw new Error('No open Chrome tabs available. Open a tab in Chrome first.')
    }

    if (typeof tabIndex === 'number') {
      const target = pages[tabIndex]
      if (!target) {
        throw new Error(`Tab index ${tabIndex} not found (open tabs: 0..${pages.length - 1}).`)
      }
      this.activePageId = this.registerPage(target)
      return target
    }

    const active = pages.find((page) => this.registerPage(page) === this.activePageId)
    if (active) {
      return active
    }
    this.activePageId = this.registerPage(pages[0])
    return pages[0]
  }

  /**
   * Render an HTML document in a temporary background tab and return a JPEG of
   * the full page. Used to compose evidence images (screenshot + notes). The
   * temporary tab is closed afterwards and never becomes the active tab.
   */
  async renderHtmlToJpeg(html: string, width = 1600): Promise<Buffer> {
    if (!this.context) {
      throw new Error('Not connected to Chrome CDP.')
    }
    const previousActive = this.activePageId
    const page = await this.context.newPage()
    try {
      await page.setViewportSize({ width, height: 900 })
      await page.setContent(html, { waitUntil: 'load' })
      return await page.screenshot({ type: 'jpeg', quality: 85, fullPage: true })
    } finally {
      await page.close().catch(() => {})
      this.activePageId = previousActive
    }
  }

  async newTab(url?: string): Promise<TabInfo> {
    if (!this.context) {
      throw new Error('Not connected to Chrome CDP.')
    }
    const page = await this.context.newPage()
    const pageId = this.registerPage(page)
    this.activePageId = pageId
    if (url) {
      await page.goto(url, { waitUntil: 'domcontentloaded' })
    }
    await page.bringToFront()
    const tabs = await this.listTabs()
    const created = tabs.find((tab) => tab.pageId === pageId)
    if (!created) {
      throw new Error('Failed to register newly opened tab.')
    }
    return created
  }

  async switchTab(tabIndex: number): Promise<TabInfo> {
    const page = this.getPage(tabIndex)
    await page.bringToFront()
    const pageId = this.registerPage(page)
    this.activePageId = pageId
    const tabs = await this.listTabs()
    const selected = tabs.find((tab) => tab.pageId === pageId)
    if (!selected) {
      throw new Error(`Failed to switch to tab ${tabIndex}.`)
    }
    return selected
  }

  resolveElementRef(
    tabIndex: number | undefined,
    refOrSelector: string
  ): InteractiveElementRef | null {
    const page = this.getPage(tabIndex)
    const pageId = this.registerPage(page)
    const refMap = this.lastElementsByPage.get(pageId)
    if (!refMap) {
      return null
    }
    const normalized = refOrSelector
      .replace(/^\[?ref=/, '')
      .replace(/\]$/, '')
      .trim()
    return refMap.get(normalized) ?? null
  }

  async captureSnapshot(
    tabIndex?: number,
    options: SnapshotOptions = {}
  ): Promise<DomSnapshotPayload> {
    const page = this.getPage(tabIndex)
    const pages = this.getLivePages()
    const resolvedIndex = Math.max(0, pages.indexOf(page))
    const pageId = this.registerPage(page)
    const maxChars = options.maxA11yChars ?? MAX_A11Y_CHARS

    let title = ''
    try {
      title = redactSensitiveText(await page.title())
    } catch {
      title = ''
    }

    let rawAria = ''
    try {
      rawAria = await page.locator('body').ariaSnapshot()
    } catch {
      rawAria = ''
    }

    const elements = await this.extractInteractiveElements(page)
    const refMap = new Map<string, InteractiveElementRef>()
    for (const el of elements) {
      refMap.set(el.ref, el)
    }
    this.lastElementsByPage.set(pageId, refMap)

    let a11yTree = redactAriaSnapshot(rawAria)
    if (!a11yTree.trim()) {
      a11yTree = elements
        .map((el) => `[${el.ref}] ${el.role} "${el.name}" (${el.selector})`)
        .join('\n')
    }
    // The browser's own validation popup is not in the accessibility tree or the screenshot.
    let invalidFields: string[] = []
    try {
      invalidFields = await page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLInputElement>('input, select, textarea'))
          .filter((el) => el.willValidate && !el.form?.noValidate && !el.validity.valid)
          .map(
            (el) =>
              `- "${el.labels?.[0]?.textContent?.trim() || el.name || el.type}": ${el.validationMessage}`
          )
      )
    } catch {
      invalidFields = []
    }
    if (invalidFields.length > 0) {
      a11yTree = [
        'Fields the browser currently rejects (its popup shows this text when the form is submitted):',
        ...invalidFields.map((line) => redactSensitiveText(line)),
        '',
        a11yTree,
      ].join('\n')
    }

    if (a11yTree.length > maxChars) {
      a11yTree = `${a11yTree.slice(0, maxChars)}\n... [TRUNCATED]`
    }

    let screenshotB64: string | undefined
    if (options.includeScreenshot) {
      const buffer = await page.screenshot({ type: 'jpeg', quality: 65, fullPage: false })
      screenshotB64 = buffer.toString('base64')
    }

    return {
      tabIndex: resolvedIndex,
      pageId,
      url: page.url(),
      title,
      a11yTree,
      elements,
      screenshotB64,
      capturedAt: new Date().toISOString(),
    }
  }

  async startTracing(): Promise<boolean> {
    return this.runTracingExclusive(async () => {
      if (!this.context || this.tracingActive) {
        return false
      }
      try {
        await this.context.tracing.start({
          screenshots: true,
          snapshots: true,
          sources: false,
        })
        this.tracingActive = true
        return true
      } catch {
        this.tracingActive = false
        return false
      }
    })
  }

  async stopTracing(outputPath: string): Promise<string | null> {
    return this.runTracingExclusive(async () => {
      if (!this.context || !this.tracingActive) {
        return null
      }
      this.tracingActive = false
      try {
        await this.context.tracing.stop({ path: outputPath })
        return outputPath
      } catch {
        return null
      }
    })
  }

  private runTracingExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tracingLock.then(fn, fn)
    this.tracingLock = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  private async extractInteractiveElements(page: Page): Promise<InteractiveElementRef[]> {
    try {
      const raw = await page.evaluate(() => {
        const nodes = Array.from(
          document.querySelectorAll<HTMLElement>(
            'a[href], button, input, select, textarea, [role="button"], [role="link"], [role="textbox"], [role="checkbox"], [role="radio"], [role="combobox"], [role="tab"]'
          )
        )
        const results: Array<{
          tag: string
          role: string
          name: string
          selector: string
          type: string
        }> = []

        const cssEscape = (val: string) => val.replace(/["\\]/g, '\\$&')

        const isUnique = (sel: string): boolean => {
          try {
            return document.querySelectorAll(sel).length === 1
          } catch {
            return false
          }
        }

        const buildUniqueCssPath = (target: HTMLElement): string => {
          const parts: string[] = []
          let current: HTMLElement | null = target

          while (current && current.nodeType === Node.ELEMENT_NODE) {
            const curTag = current.tagName.toLowerCase()
            if (current.id) {
              const idSel = `#${cssEscape(current.id)}`
              const candidate = parts.length > 0 ? `${idSel} > ${parts.join(' > ')}` : idSel
              if (isUnique(candidate)) {
                return candidate
              }
            }
            if (curTag === 'body' || curTag === 'html') {
              parts.unshift(curTag)
              break
            }
            const siblings = Array.from(current.parentElement?.children ?? []).filter(
              (child) => child.tagName === current!.tagName
            )
            const nth = siblings.indexOf(current) + 1
            parts.unshift(`${curTag}:nth-of-type(${nth})`)
            current = current.parentElement
          }

          return parts.join(' > ')
        }

        for (const el of nodes) {
          const rect = el.getBoundingClientRect()
          if (rect.width === 0 && rect.height === 0) {
            continue
          }
          const tag = el.tagName.toLowerCase()
          const inputEl = el as HTMLInputElement
          const type = inputEl.type ? inputEl.type.toLowerCase() : ''
          const role = el.getAttribute('role') || (tag === 'a' ? 'link' : tag)
          const label =
            el.getAttribute('aria-label') ||
            el.getAttribute('placeholder') ||
            el.getAttribute('name') ||
            el.innerText?.trim() ||
            el.getAttribute('title') ||
            ''

          let selector = ''
          const testId = el.getAttribute('data-testid')
          if (testId && isUnique(`[data-testid="${cssEscape(testId)}"]`)) {
            selector = `[data-testid="${cssEscape(testId)}"]`
          } else if (el.id && isUnique(`#${cssEscape(el.id)}`)) {
            selector = `#${cssEscape(el.id)}`
          } else if (
            el.getAttribute('name') &&
            isUnique(`${tag}[name="${cssEscape(el.getAttribute('name')!)}"]`)
          ) {
            selector = `${tag}[name="${cssEscape(el.getAttribute('name')!)}"]`
          } else if (
            el.getAttribute('aria-label') &&
            isUnique(`${tag}[aria-label="${cssEscape(el.getAttribute('aria-label')!)}"]`)
          ) {
            selector = `${tag}[aria-label="${cssEscape(el.getAttribute('aria-label')!)}"]`
          } else {
            selector = buildUniqueCssPath(el)
          }

          results.push({
            tag,
            role,
            name: label.slice(0, 120),
            selector,
            type,
          })

          if (results.length >= 150) {
            break
          }
        }
        return results
      })

      return raw.map((item, idx) => {
        const sensitive = isSensitiveFieldLabel(item.name, item.type)
        return {
          ref: `e${idx + 1}`,
          role: item.role,
          name: sensitive ? `[SENSITIVE:${item.role}]` : redactSensitiveText(item.name),
          selector: item.selector,
          tag: item.tag,
          type: item.type || undefined,
          redacted: sensitive || undefined,
        }
      })
    } catch {
      return []
    }
  }
}
