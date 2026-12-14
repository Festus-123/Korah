import { test } from '@japa/runner'
import { ExecutionEngineService } from '#services/execution_engine_service'
import type { CdpBrowserService } from '#services/cdp_browser_service'

test.group('ExecutionEngineService screenshot flag', () => {
  test('omits screenshots in DETERMINISTIC mode when deterministicScreenshots=false', ({
    assert,
  }) => {
    const fakeBrowser = {} as CdpBrowserService
    const engineNoShots = new ExecutionEngineService(
      fakeBrowser,
      {
        onStepResult: () => {},
        onSnapshot: () => {},
        onLog: () => {},
      },
      { deterministicScreenshots: false }
    )

    assert.isFalse(engineNoShots.shouldIncludeScreenshot('DETERMINISTIC'))
    assert.isTrue(engineNoShots.shouldIncludeScreenshot('EXPLORATORY'))

    const engineWithShots = new ExecutionEngineService(fakeBrowser, {
      onStepResult: () => {},
      onSnapshot: () => {},
      onLog: () => {},
    })
    assert.isTrue(engineWithShots.shouldIncludeScreenshot('DETERMINISTIC'))
    assert.isTrue(engineWithShots.shouldIncludeScreenshot('EXPLORATORY'))
  })
})

test.group('ExecutionEngineService count assertion', () => {
  test('counts every match instead of only the first element', async ({ assert }) => {
    // 13 matches in total; .first() narrows to 1 (the old bug reported 1).
    const allMatches = { count: async () => 13, first: () => ({ count: async () => 1 }) }
    const fakePage = {
      url: () => 'https://app.example.com/projects',
      locator: () => allMatches,
      waitForLoadState: async () => {},
      waitForTimeout: async () => {},
    }
    const fakeBrowser = {
      isConnected: true,
      getActiveTabIndex: () => 0,
      getPage: () => fakePage,
      resolveElementRef: () => null,
      captureSnapshot: async () => ({
        tabIndex: 0,
        pageId: 'tab-1',
        url: fakePage.url(),
        title: 'Projects',
        a11yTree: '',
        elements: [],
        capturedAt: new Date().toISOString(),
      }),
    } as unknown as CdpBrowserService
    const engine = new ExecutionEngineService(
      fakeBrowser,
      { onStepResult: () => {}, onSnapshot: () => {}, onLog: () => {} },
      { deterministicScreenshots: false }
    )

    const ok = await engine.executeAction({
      type: 'EXECUTE_ACTION',
      runId: 'r1',
      stepId: 's1',
      action: 'assert',
      target: 'article',
      value: '13',
      assertOp: 'count',
    })
    assert.equal(ok.status, 'SUCCESS')

    const wrong = await engine.executeAction({
      type: 'EXECUTE_ACTION',
      runId: 'r1',
      stepId: 's2',
      action: 'assert',
      target: 'article',
      value: '1',
      assertOp: 'count',
    })
    assert.equal(wrong.status, 'ERROR')
    assert.include(wrong.detail, 'got 13')
  })
})
