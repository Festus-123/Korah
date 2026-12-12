import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from '@japa/runner'
import { ActionLoggerService } from '#services/action_logger'

test.group('ActionLoggerService', () => {
  test('writes readable log and jsonl while stripping base64 screenshots and secrets', async ({
    assert,
  }) => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'qa-worker-log-test-'))
    try {
      const logger = new ActionLoggerService(tmpDir)
      logger.record({
        direction: 'CLI',
        event: '/run',
        detail: { target: 'all' },
      })
      logger.record({
        direction: 'OUT',
        event: 'DOM_SNAPSHOT',
        runId: 'run-1',
        stepId: 'step-1',
        detail: {
          url: 'https://app.test/login',
          a11yTree: 'a'.repeat(500),
          screenshotB64: 'b'.repeat(4000),
          authNote: 'Bearer secret_token_123',
        },
      })

      const lines = await logger.tail(10)
      assert.lengthOf(lines, 2)
      assert.include(lines[0], '[CLI] /run')
      assert.include(lines[1], '[screenshot:')
      assert.include(lines[1], '[a11yTree:500chars]')
      assert.notInclude(lines[1], 'secret_token_123')

      const jsonl = await readFile(logger.jsonlLogPath, 'utf8')
      const rows = jsonl.trim().split('\n')
      assert.lengthOf(rows, 2)
      const second = JSON.parse(rows[1]) as { runId: string; stepId: string }
      assert.equal(second.runId, 'run-1')
      assert.equal(second.stepId, 'step-1')
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  })
})
