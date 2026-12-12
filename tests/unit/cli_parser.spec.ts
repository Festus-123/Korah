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

  test('validates /sheet subcommands, /run --tab, /save-case --tab, and /doc arguments', ({
    assert,
  }) => {
    assert.deepEqual(parseSlashCommand('/sheet sync'), { name: 'sheet', subcommand: 'sync' })
    assert.deepEqual(parseSlashCommand('/sheet tabs'), { name: 'sheet', subcommand: 'tabs' })
    assert.deepEqual(parseSlashCommand('/sheet use Smoke_Tests'), {
      name: 'sheet',
      subcommand: 'use',
      tab: 'Smoke_Tests',
    })
    assert.deepEqual(parseSlashCommand('/sheet sync --tab Regression --module Auth --all'), {
      name: 'sheet',
      subcommand: 'sync',
      tab: 'Regression',
      module: 'Auth',
      all: true,
    })
    assert.deepEqual(parseSlashCommand('/run HB_001 --tab Smoke_Tests'), {
      name: 'run',
      target: 'HB_001',
      tab: 'Smoke_Tests',
    })
    assert.deepEqual(parseSlashCommand('/save-case --tab Exploratory_Cases'), {
      name: 'save-case',
      tab: 'Exploratory_Cases',
    })
    assert.equal(parseSlashCommand('/sheet push')?.name, 'invalid')
    assert.deepEqual(parseSlashCommand('/logs 40'), { name: 'logs', lines: 40 })
    assert.deepEqual(parseSlashCommand('/logs'), { name: 'logs', lines: 25 })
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
