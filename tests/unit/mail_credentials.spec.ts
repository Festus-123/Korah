import { test } from '@japa/runner'
import {
  chromeCandidates,
  extractCodes,
  extractLinks,
  isFreshReceived,
  mailboxName,
  redactTokens,
} from '#services/mail_helper'
import {
  MAX_MOBILE_ACCOUNTS,
  MOBILE_SECTION,
  addMobileAccount,
  nextMobileEmail,
} from '#services/credentials_log'

test.group('Mailinator address handling', () => {
  test('accepts public mailinator addresses and bare names', ({ assert }) => {
    assert.equal(mailboxName('Tester001@Mailinator.com'), 'tester001')
    assert.equal(mailboxName('mtester002'), 'mtester002')
    assert.equal(mailboxName(' a.b+c@mailinator.com '), 'a.b+c')
  })

  test('refuses other domains and anything that could redirect the tab', ({ assert }) => {
    assert.isNull(mailboxName('someone@gmail.com'))
    assert.isNull(mailboxName(''))
    assert.isNull(mailboxName('a/b@mailinator.com'))
    assert.isNull(mailboxName('x?to=y@mailinator.com'))
    assert.isNull(mailboxName('../etc'))
  })
})

test.group('Code and link extraction', () => {
  test('labelled codes win, years and long numbers are ignored', ({ assert }) => {
    const codes = extractCodes('Your verification code is 482913. Sent in 2026. Ref 123456789012')
    assert.equal(codes[0], '482913')
    assert.notInclude(codes, '2026')
    assert.notInclude(codes, '123456789012')
  })

  test('finds a bare code in a subject-style line', ({ assert }) => {
    assert.include(extractCodes('Use 7391 to sign in'), '7391')
  })

  test('digits inside words, emails and urls are not codes', ({ assert }) => {
    assert.deepEqual(extractCodes('order abc123456 from user1234@x.com see /p/55555'), [])
  })

  test('links drop mailinator chrome and images', ({ assert }) => {
    const links = extractLinks([
      'https://app.example.com/verify?token=abc',
      'https://www.mailinator.com/v4/public/x',
      'https://cdn.example.com/logo.png',
      'mailto:a@b.com',
      'https://app.example.com/verify?token=abc',
    ])
    assert.deepEqual(links, ['https://app.example.com/verify?token=abc'])
  })

  test('long tokens are hidden in previews', ({ assert }) => {
    assert.equal(redactTokens(`hi ${'a'.repeat(40)} there`), 'hi [token] there')
  })
})

test.group('Freshness', () => {
  test('recent relative times count, old ones do not', ({ assert }) => {
    assert.isTrue(isFreshReceived('just now'))
    assert.isTrue(isFreshReceived('12 secs ago'))
    assert.isTrue(isFreshReceived('a minute ago'))
    assert.isTrue(isFreshReceived('2 mins ago'))
    assert.isFalse(isFreshReceived('45 mins ago'))
    assert.isFalse(isFreshReceived('3 hours ago'))
    assert.isFalse(isFreshReceived(''))
  })

  test('Chrome candidates honour CHROME_PATH first', ({ assert }) => {
    const list = chromeCandidates({ CHROME_PATH: 'X:\\chrome.exe' }, 'win32')
    assert.equal(list[0], 'X:\\chrome.exe')
  })
})

const BASE =
  '# QA credentials log\n\n## Account register\n\n| # | Email |\n|---|---|\n| 0 | web@mailinator.com |\n'

test.group('Mobile credentials log', () => {
  test('creates a tagged mobile section without touching web accounts', ({ assert }) => {
    const r = addMobileAccount(
      BASE,
      {
        email: 'mtester001@mailinator.com',
        password: 'MTester001!',
        app: 'com.example.app',
        status: 'created',
      },
      '2026-12-22'
    )
    assert.isTrue(r.ok)
    if (!r.ok) return
    assert.equal(r.action, 'added')
    assert.include(r.content, MOBILE_SECTION)
    assert.include(r.content, '| 0 | web@mailinator.com |')
    assert.include(
      r.content,
      '| 1 | mtester001@mailinator.com | MTester001! | com.example.app | created | 2026-12-22 |'
    )
    assert.include(r.content, '[MOBILE] Account created: mtester001@mailinator.com')
  })

  test('the same email is updated in place, not duplicated', ({ assert }) => {
    const first = addMobileAccount(BASE, {
      email: 'm1@mailinator.com',
      password: 'a1',
      app: 'p.q',
      status: 'created',
    })
    assert.isTrue(first.ok)
    if (!first.ok) return
    const second = addMobileAccount(first.content, {
      email: 'M1@mailinator.com',
      password: 'b2',
      app: 'p.q',
      status: 'password-change',
    })
    assert.isTrue(second.ok)
    if (!second.ok) return
    assert.equal(second.action, 'updated')
    assert.lengthOf(second.content.match(/^\| 1 \| m1@mailinator\.com/gm) ?? [], 1)
    assert.include(second.content, '| b2 |')
  })

  test('refuses a sixth mobile account', ({ assert }) => {
    let content = BASE
    for (let i = 1; i <= MAX_MOBILE_ACCOUNTS; i += 1) {
      const r = addMobileAccount(content, {
        email: `m${i}@mailinator.com`,
        password: 'x',
        app: 'p.q',
        status: 'created',
      })
      assert.isTrue(r.ok)
      if (r.ok) content = r.content
    }
    const over = addMobileAccount(content, {
      email: 'm6@mailinator.com',
      password: 'x',
      app: 'p.q',
      status: 'created',
    })
    assert.isFalse(over.ok)
    if (!over.ok) assert.include(over.error, 'limit')
    // the slots are ordered 1..5
    assert.include(content, '| 5 | m5@mailinator.com')
  })

  test('table-breaking characters in notes are neutralised and CRLF files stay CRLF', ({
    assert,
  }) => {
    const crlf = BASE.replaceAll('\n', '\r\n')
    const r = addMobileAccount(crlf, {
      email: 'm1@mailinator.com',
      password: 'x',
      app: 'p.q',
      status: 'created',
      note: 'a | b\nc',
    })
    assert.isTrue(r.ok)
    if (!r.ok) return
    assert.include(r.content, 'a b c |')
    assert.notInclude(r.content.replaceAll('\r\n', ''), '\n')
  })

  test('rejects bad emails and empty passwords', ({ assert }) => {
    assert.isFalse(
      addMobileAccount(BASE, { email: 'nope', password: 'x', app: 'a.b', status: 's' }).ok
    )
    assert.isFalse(
      addMobileAccount(BASE, { email: 'a@b.co', password: '', app: 'a.b', status: 's' }).ok
    )
  })

  test('next suggested account skips the ones already used', ({ assert }) => {
    assert.deepEqual(nextMobileEmail([]), {
      email: 'mtester001@mailinator.com',
      password: 'MTester001!',
    })
    assert.equal(
      nextMobileEmail(['mtester001@mailinator.com', 'MTESTER002@mailinator.com']).email,
      'mtester003@mailinator.com'
    )
  })
})
