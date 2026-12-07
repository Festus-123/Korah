import { test } from '@japa/runner'
import { parseNebulaMessage, serializeWorkerMessage } from '#types/protocol'

test.group('Protocol message contract', () => {
  test('parses valid EXECUTE_ACTION and VERIFICATION_STATUS messages', ({ assert }) => {
    const actionRaw = JSON.stringify({
      type: 'EXECUTE_ACTION',
      runId: 'run-101',
      stepId: 'step-1',
      tabIndex: 0,
      action: 'click',
      target: 'e4',
    })
    const action = parseNebulaMessage(actionRaw)
    assert.isNotNull(action)
    assert.equal(action?.type, 'EXECUTE_ACTION')

    const verifyRaw = JSON.stringify({
      type: 'VERIFICATION_STATUS',
      runId: 'run-101',
      stepId: 'step-1',
      passed: true,
      checkedCriteria: 'Dashboard heading is visible',
      retryCount: 0,
    })
    const verify = parseNebulaMessage(verifyRaw)
    assert.isNotNull(verify)
    assert.equal(verify?.type, 'VERIFICATION_STATUS')
  })

  test('rejects invalid JSON or unknown message types', ({ assert }) => {
    assert.isNull(parseNebulaMessage('not-json'))
    assert.isNull(parseNebulaMessage(JSON.stringify({ type: 'UNKNOWN_EVENT' })))
  })

  test('serializes WORKER_READY message', ({ assert }) => {
    const serialized = serializeWorkerMessage({
      type: 'WORKER_READY',
      workerId: 'worker-1',
      tabs: [
        { tabIndex: 0, pageId: 'tab-1', title: 'Home', url: 'https://example.com', active: true },
      ],
    })
    const decoded = JSON.parse(serialized) as { type: string; workerId: string; tabs: unknown[] }
    assert.equal(decoded.type, 'WORKER_READY')
    assert.equal(decoded.workerId, 'worker-1')
    assert.lengthOf(decoded.tabs, 1)
  })
})
