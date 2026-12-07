import { test } from '@japa/runner'
import { isSensitiveFieldLabel, redactAriaSnapshot, redactSensitiveText } from '#services/redaction'

test.group('Secret & PII redaction', () => {
  test('detects password, OTP, and token fields', ({ assert }) => {
    assert.isTrue(isSensitiveFieldLabel('Email', 'password'))
    assert.isTrue(isSensitiveFieldLabel('Enter 2FA OTP code', 'text'))
    assert.isFalse(isSensitiveFieldLabel('Search products', 'search'))
  })

  test('redacts bearer tokens and sensitive values in ARIA snapshots', ({ assert }) => {
    const raw = [
      '- textbox "Username": "alice@example.com"',
      '- textbox "Password": "super-secret-value"',
      '- text "Authorization Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig"',
    ].join('\n')

    const clean = redactAriaSnapshot(raw)
    assert.include(clean, 'alice@example.com')
    assert.notInclude(clean, 'super-secret-value')
    assert.include(clean, '[REDACTED]')
    assert.notInclude(clean, 'eyJhbGciOiJIUzI1NiJ9')
  })

  test('redacts bearer tokens from error details', ({ assert }) => {
    const clean = redactSensitiveText('Header failed: Bearer abcDEF_123.456')
    assert.equal(clean, 'Header failed: Bearer [REDACTED]')
  })
})
