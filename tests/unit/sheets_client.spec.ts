import { test } from '@japa/runner'
import { SheetsClientService } from '#services/sheets_client_service'

test.group('SheetsClientService (example.code.gs contract)', () => {
  test('sends token/all/module params to doGet and parses testCases', async ({ assert }) => {
    let capturedUrl = ''
    const mockFetch: typeof fetch = async (input) => {
      capturedUrl = String(input)
      return new Response(
        JSON.stringify({
          status: 'ok',
          count: 1,
          testCases: [
            {
              rowNumber: 2,
              id: 'HB_001',
              featureModule: 'Authentication',
              testDescription: 'Valid user login',
              preCondition: 'User is registered',
              stepsToReproduce: '1. Open /login\n2. Submit credentials',
              testData: 'user@example.com',
              expectedResult: 'Redirected to dashboard',
              actualResult: '',
              status: 'Not Tested',
              severity: '',
              recommendation: '',
              evidence: '',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const client = new SheetsClientService({
      webAppUrl: 'https://script.google.com/macros/s/demo/exec',
      token: 'top-secret',
      fetchImpl: mockFetch,
    })

    const rows = await client.fetchPendingTestCases('Auth', 'Smoke_Tests')
    assert.include(capturedUrl, 'token=top-secret')
    assert.include(capturedUrl, 'module=Auth')
    assert.include(capturedUrl, 'sheet=Smoke_Tests')
    assert.notInclude(capturedUrl, 'all=true')
    assert.lengthOf(rows, 1)
    assert.equal(rows[0].id, 'HB_001')
    assert.equal(rows[0].rowNumber, 2)
  })

  test('lists available tabs via ?action=list_tabs', async ({ assert }) => {
    let capturedUrl = ''
    const mockFetch: typeof fetch = async (input) => {
      capturedUrl = String(input)
      return new Response(
        JSON.stringify({ status: 'ok', tabs: ['Test_Suite', 'Smoke_Tests', 'Regression'] }),
        { status: 200 }
      )
    }

    const client = new SheetsClientService({
      webAppUrl: 'https://script.google.com/macros/s/demo/exec',
      token: 'top-secret',
      fetchImpl: mockFetch,
    })

    const tabs = await client.listSheetTabs()
    assert.include(capturedUrl, 'action=list_tabs')
    assert.include(capturedUrl, 'token=top-secret')
    assert.deepEqual(tabs, ['Test_Suite', 'Smoke_Tests', 'Regression'])
  })

  test('posts update_result matching doPost schema', async ({ assert }) => {
    let capturedBody = ''
    let capturedRedirect: RequestRedirect | undefined

    const mockFetch: typeof fetch = async (_input, init) => {
      capturedBody = String(init?.body ?? '')
      capturedRedirect = init?.redirect
      return new Response(
        JSON.stringify({ status: 'ok', message: 'Test result updated', rowNumber: 2 }),
        { status: 200 }
      )
    }

    const client = new SheetsClientService({
      webAppUrl: 'https://script.google.com/macros/s/demo/exec',
      token: 'top-secret',
      fetchImpl: mockFetch,
    })

    const res = await client.updateTestResult(
      { rowNumber: 2, id: 'HB_001' },
      {
        actualResult: 'Dashboard loaded cleanly',
        status: 'Pass',
        severity: '',
        recommendation: '',
        evidence: 'traces/run-9-pass.zip',
      },
      'Smoke_Tests'
    )

    assert.equal(capturedRedirect, 'follow')
    assert.equal(res.rowNumber, 2)
    const decoded = JSON.parse(capturedBody) as {
      token: string
      action: string
      sheet: string
      rowNumber: number
      id: string
      data: { status: string; evidence: string }
    }
    assert.equal(decoded.token, 'top-secret')
    assert.equal(decoded.action, 'update_result')
    assert.equal(decoded.sheet, 'Smoke_Tests')
    assert.equal(decoded.rowNumber, 2)
    assert.equal(decoded.data.status, 'Pass')
    assert.equal(decoded.data.evidence, 'traces/run-9-pass.zip')
  })

  test('posts add_case and throws on Apps Script error payload', async ({ assert }) => {
    const okFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          status: 'ok',
          message: 'New test case appended',
          id: 'TC_002',
          rowNumber: 3,
        }),
        { status: 200 }
      )

    const okClient = new SheetsClientService({
      webAppUrl: 'https://script.google.com/macros/s/demo/exec',
      token: 'top-secret',
      fetchImpl: okFetch,
    })
    const added = await okClient.addTestCase({
      featureModule: 'Checkout',
      testDescription: 'Apply coupon code',
      stepsToReproduce: '1. Add item\n2. Apply SAVE10',
      expectedResult: '10% discount applied',
      status: 'Not Tested',
    })
    assert.equal(added.id, 'TC_002')

    const errFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 200 })

    const badClient = new SheetsClientService({
      webAppUrl: 'https://script.google.com/macros/s/demo/exec',
      token: 'wrong',
      fetchImpl: errFetch,
    })
    await assert.rejects(() => badClient.fetchPendingTestCases(), /Unauthorized/)
  })
})
