/**
 * Utilities to prevent passwords, OTP codes, payment fields, and bearer tokens
 * from leaking into DOM snapshots, logs, or remote Nebula payloads.
 */

const SENSITIVE_FIELD_RE =
  /\b(password|passwd|passcode|pin|otp|2fa|mfa|totp|cvv|cvc|card[_-]?number|secret|token|api[_-]?key|private[_-]?key)\b/i

const BEARER_TOKEN_RE = /(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi

export function isSensitiveFieldLabel(label?: string, inputType?: string): boolean {
  if (inputType && inputType.toLowerCase() === 'password') {
    return true
  }
  return Boolean(label && SENSITIVE_FIELD_RE.test(label))
}

export function redactSensitiveText(text: string): string {
  if (!text) {
    return text
  }
  return text.replace(BEARER_TOKEN_RE, '$1[REDACTED]')
}

export function redactAriaSnapshot(snapshot: string): string {
  if (!snapshot) {
    return snapshot
  }

  return snapshot
    .split('\n')
    .map((line) => {
      if (SENSITIVE_FIELD_RE.test(line)) {
        // Keep the control role/label structure while masking quoted values after ": "
        return line.replace(/:\s+"[^"]*"/, ': "[REDACTED]"')
      }
      return redactSensitiveText(line)
    })
    .join('\n')
}
