import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from '@japa/runner'
import { ActionLoggerService } from '#services/action_logger'
import { AgyBridgeService } from '#services/agy_bridge_service'
import type { CdpBrowserService } from '#services/cdp_browser_service'
import { EvidenceUploaderService } from '#services/evidence_uploader_service'
import { ExecutionEngineService } from '#services/execution_engine_service'
import { SheetsClientService } from '#services/sheets_client_service'

test.group('AgyBridgeService evidence policy', () => {
  test('clears evidence on Pass and writes an imgbb URL (never a .zip) on Fail', async ({
    assert,
  }) => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'bridge-evidence-'))
    const fakeBrowser = {
      isConnected: true,
      getActiveTabIndex: () => 0,
      getPage: () => ({ url: () => 'https://app.example.com/' }),
      listTabs: async () => [],
      startTracing: async () => true,
      stopTracing: async (out: string) => out,
      captureSnapshot: async (_tab?: number, opts?: { includeScreenshot?: boolean }) => ({
        tabIndex: 0,
        pageId: 'tab-1',
        url: 'https://app.example.com/',
        title: 'Home',
        a11yTree: '- heading "Home"',
        elements: [],
        capturedAt: new Date().toISOString(),
        ...(opts?.includeScreenshot ? { screenshotB64: 'QUJD' } : {}),
      }),
    } as unknown as CdpBrowserService

    const actionLog = new ActionLoggerService(path.join(tmpDir, 'logs'))
    const engine = new ExecutionEngineService(
      fakeBrowser,
      { onStepResult: () => {}, onSnapshot: () => {}, onLog: () => {} },
      { tracesDir: path.join(tmpDir, 'traces'), deterministicScreenshots: false }
    )

    const sheetPosts: { id?: string; data: Record<string, string> }[] = []
    const sheets = new SheetsClientService({
      webAppUrl: 'https://script.google.com/macros/s/demo/exec',
      fetchImpl: async (_input, init) => {
        if (init?.method === 'POST') {
          sheetPosts.push(JSON.parse(String(init.body)))
        }
        return new Response(JSON.stringify({ status: 'ok' }), { status: 200 })
      },
    })

    let uploads = 0
    const evidence = new EvidenceUploaderService({
      apiKey: 'k',
      fetchImpl: async () => {
        uploads += 1
        return new Response(
          JSON.stringify({ success: true, data: { url: `https://i.ibb.co/u/${uploads}.jpg` } }),
          { status: 200 }
        )
      },
    })

    const bridge = new AgyBridgeService({
      brainMode: 'claude',
      port: 0,
      browser: fakeBrowser,
      engine,
      sheets,
      actionLog,
      evidence,
    })

    const post = async (base: string, route: string, body: unknown) => {
      const r = await fetch(`${base}/claude${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      return (await r.json()) as Record<string, any>
    }

    try {
      const base = await bridge.start()

      // PASS run: no upload, evidence cleared even if a trace path is supplied.
      await post(base, '/run/start', { runId: 'r-pass', testId: 'TC-01' })
      const passFinish = await post(base, '/run/finish', { runId: 'r-pass', verdict: 'PASS' })
      assert.isNull(passFinish.evidenceUrl)
      assert.equal(uploads, 0)
      const passUpd = await post(base, '/sheets/update', {
        id: 'TC-01',
        data: { status: 'Pass', actualResult: 'OK', evidence: 'C:\\traces\\r-pass.zip' },
      })
      assert.equal(passUpd.evidence, '')
      assert.equal(sheetPosts[0].data.evidence, '')

      // FAIL run: screenshot uploaded at finish, .zip path swapped for the URL.
      await post(base, '/run/start', { runId: 'r-fail', testId: 'TC-04' })
      const failFinish = await post(base, '/run/finish', { runId: 'r-fail', verdict: 'FAIL' })
      assert.equal(failFinish.evidenceUrl, 'https://i.ibb.co/u/1.jpg')
      const failUpd = await post(base, '/sheets/update', {
        id: 'TC-04',
        data: { status: 'Fail', actualResult: 'Broken link', evidence: failFinish.tracePath },
      })
      assert.equal(failUpd.evidence, 'https://i.ibb.co/u/1.jpg')
      assert.equal(sheetPosts[1].data.evidence, 'https://i.ibb.co/u/1.jpg')

      // Explicit URL is kept as-is.
      const keep = await post(base, '/sheets/update', {
        id: 'TC-04',
        data: { status: 'Fail', evidence: 'https://i.ibb.co/custom.png' },
      })
      assert.equal(keep.evidence, 'https://i.ibb.co/custom.png')

      // Fail without any evidence available -> cleared + warning (no .zip leaks).
      const none = await post(base, '/sheets/update', {
        id: 'TC-99',
        data: { status: 'Fail', evidence: 'C:\\traces\\x.zip' },
      })
      assert.equal(none.evidence, '')
      assert.lengthOf(none.warnings, 1)

      // Manual upload endpoint stores the URL for the test ID.
      const manual = await post(base, '/evidence/upload', { testId: 'TC-07', tabIndex: 0 })
      assert.equal(manual.evidenceUrl, 'https://i.ibb.co/u/2.jpg')
      const blocked = await post(base, '/sheets/update', {
        id: 'TC-07',
        data: { status: 'Blocked' },
      })
      assert.equal(blocked.evidence, 'https://i.ibb.co/u/2.jpg')
    } finally {
      await bridge.stop()
      await actionLog.flush()
      await rm(tmpDir, { recursive: true, force: true })
    }
  })
})
