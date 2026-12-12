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
