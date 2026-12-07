import { test } from '@japa/runner'
import { parseSlashCommand, tokenizeArgs } from '#services/cli_repl_service'

test.group('CLI slash command parser', () => {
  test('tokenizes quoted arguments accurately', ({ assert }) => {
    const tokens = tokenizeArgs('"Verify checkout flow" --tab 2')
    assert.deepEqual(tokens, ['Verify checkout flow', '--tab', '2'])
  })

  test('parses /explore with quoted goal and --tab flag', ({ assert }) => {
    const parsed = parseSlashCommand('/explore "Test user signup & verification" --tab 1')
    assert.deepEqual(parsed, {
      name: 'explore',
      goal: 'Test user signup & verification',
      tabIndex: 1,
    })
  })

  test('parses /resume with optional note', ({ assert }) => {
    const withNote = parseSlashCommand('/resume Solved CAPTCHA and clicked continue')
    assert.deepEqual(withNote, {
      name: 'resume',
      note: 'Solved CAPTCHA and clicked continue',
    })

    const withoutNote = parseSlashCommand('/resume')
    assert.deepEqual(withoutNote, { name: 'resume', note: '' })
  })

  test('validates /sheet sync and /doc arguments', ({ assert }) => {
    assert.deepEqual(parseSlashCommand('/sheet sync'), { name: 'sheet', subcommand: 'sync' })
    assert.equal(parseSlashCommand('/sheet push')?.name, 'invalid')
    assert.deepEqual(parseSlashCommand('/doc "./specs/prd.md"'), {
      name: 'doc',
      target: './specs/prd.md',
    })
  })

  test('returns invalid for non-slash input or unknown commands', ({ assert }) => {
    assert.equal(parseSlashCommand('hello')?.name, 'invalid')
    assert.equal(parseSlashCommand('/unknown')?.name, 'invalid')
    assert.isNull(parseSlashCommand('   '))
  })
})
