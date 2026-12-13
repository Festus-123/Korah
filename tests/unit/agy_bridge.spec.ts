import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from '@japa/runner'
import { ActionLoggerService } from '#services/action_logger'
import { AgyBridgeService } from '#services/agy_bridge_service'
import type { CdpBrowserService } from '#services/cdp_browser_service'
import { ExecutionEngineService } from '#services/execution_engine_service'
import { SheetsClientService } from '#services/sheets_client_service'

test.group('AgyBridgeService', () => {
  test('serves status, snapshot, run lifecycle, and Google Sheets endpoints on localhost', async ({
    assert,
  }) => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'agy-bridge-test-'))
    const logsDir = path.join(tmpDir, 'logs')
    const tracesDir = path.join(tmpDir, 'traces')

    const fakePage = {
      url: () => 'https://app.example.com/login',
      waitForLoadState: async () => {},
      waitForTimeout: async () => {},
      locator: () => ({
        first: () => ({
          click: async () => {},
        }),
      }),
    }

    const fakeBrowser = {
      isConnected: true,
      getActiveTabIndex: () => 0,
      getPage: () => fakePage,
      resolveElementRef: () => null,
      listTabs: async () => [
        {
          tabIndex: 0,
          pageId: 'tab-1',
          title: 'Login',
          url: 'https://app.example.com/login',
          active: true,
        },
      ],
      startTracing: async () => true,
      stopTracing: async (out: string) => out,
      captureSnapshot: async () => ({
        tabIndex: 0,
        pageId: 'tab-1',
        url: 'https://app.example.com/login',
        title: 'Login',
        a11yTree: '- button "Sign In" [ref=e1]',
        elements: [
          { ref: 'e1', role: 'button', name: 'Sign In', selector: '#sign-in', tag: 'button' },
        ],
        capturedAt: new Date().toISOString(),
      }),
    } as unknown as CdpBrowserService

    const actionLog = new ActionLoggerService(logsDir)
    const engine = new ExecutionEngineService(
      fakeBrowser,
      {
        onStepResult: () => {},
        onSnapshot: () => {},
        onLog: () => {},
      },
      { tracesDir, deterministicScreenshots: false }
    )

    const sheets = new SheetsClientService({
      webAppUrl: 'https://script.google.com/macros/s/demo/exec',
      token: 'secret',
      fetchImpl: async (input) => {
        const u = String(input)
        if (u.includes('action=list_tabs')) {
          return new Response(JSON.stringify({ status: 'ok', tabs: ['Test_Suite', 'Smoke'] }), {
            status: 200,
          })
        }
        return new Response(JSON.stringify({ status: 'ok', rowNumber: 2 }), { status: 200 })
      },
    })

    const bridge = new AgyBridgeService({
      port: 0,
      cdpPort: 9222,
      browser: fakeBrowser,
      engine,
      sheets,
      actionLog,
    })

    try {
      const baseUrl = await bridge.start()

      const statusResp = await fetch(`${baseUrl}/agy/status`)
      const statusJson = (await statusResp.json()) as {
        ok: boolean
        brainMode: string
        cdpConnected: boolean
      }
      assert.isTrue(statusJson.ok)
      assert.equal(statusJson.brainMode, 'agy')
      assert.isTrue(statusJson.cdpConnected)

      const startResp = await fetch(`${baseUrl}/agy/run/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runId: 'agy-test-1', mode: 'DETERMINISTIC', testId: 'TC-10' }),
      })
      const startJson = (await startResp.json()) as { ok: boolean; run: { runId: string } }
      assert.isTrue(startJson.ok)
      assert.equal(startJson.run.runId, 'agy-test-1')

      const actResp = await fetch(`${baseUrl}/agy/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runId: 'agy-test-1', action: 'click', target: '#sign-in' }),
      })
      const actJson = (await actResp.json()) as {
        ok: boolean
        stepResult: { status: string }
        snapshot: { a11yTree: string }
      }
      assert.isTrue(actJson.ok)
      assert.equal(actJson.stepResult.status, 'SUCCESS')
      assert.include(actJson.snapshot.a11yTree, 'Sign In')

      const finishResp = await fetch(`${baseUrl}/agy/run/finish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runId: 'agy-test-1', verdict: 'PASS' }),
      })
      const finishJson = (await finishResp.json()) as { ok: boolean; verdict: string }
      assert.isTrue(finishJson.ok)
      assert.equal(finishJson.verdict, 'PASS')

      const tabsResp = await fetch(`${baseUrl}/agy/sheets/tabs`)
      const tabsJson = (await tabsResp.json()) as { ok: boolean; tabs: string[] }
      assert.deepEqual(tabsJson.tabs, ['Test_Suite', 'Smoke'])

      const updResp = await fetch(`${baseUrl}/agy/sheets/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'TC-10',
          sheet: 'Test_Suite',
          data: { status: 'Pass', actualResult: 'Signed in cleanly' },
        }),
      })
      const updJson = (await updResp.json()) as { ok: boolean }
      assert.isTrue(updJson.ok)

      // Also verify /claude/* alias works identically when brainMode='claude'
      const claudeBridge = new AgyBridgeService({
        brainMode: 'claude',
        port: 0,
        cdpPort: 9222,
        browser: fakeBrowser,
        engine,
        sheets,
        actionLog,
      })
      try {
        const claudeUrl = await claudeBridge.start()
        const claudeResp = await fetch(`${claudeUrl}/claude/status`)
        const claudeStatus = (await claudeResp.json()) as {
          ok: boolean
          brainMode: string
        }
        assert.isTrue(claudeStatus.ok)
        assert.equal(claudeStatus.brainMode, 'claude')
      } finally {
        await claudeBridge.stop()
      }
    } finally {
      await bridge.stop()
      await actionLog.flush()
      await rm(tmpDir, { recursive: true, force: true })
    }
  })
})
