import { test } from '@japa/runner'
import { buildEvidenceHtml, escapeHtml, normalizeNotes } from '#services/evidence_composer'

test.group('Evidence composer', () => {
  test('builds one page with header, every screenshot and the notes panel', ({ assert }) => {
    const html = buildEvidenceHtml({
      testId: 'HB_019',
      verdict: 'FAIL',
      pageUrl: 'https://app.example.com/login?x=1&y=<2>',
      pageTitle: 'Login',
      capturedAt: '2026-12-14T21:00:00Z',
      images: [
        { label: 'Page screenshot (tab 0)', base64: 'QUJD' },
        { label: 'zoom.png', base64: 'WFla', mime: 'image/png' },
      ],
      notes: ['5 requests sent\n#1 422', '<script>alert(1)</script>'],
    })
    assert.include(html, 'HB_019')
    assert.include(html, '>FAIL<')
    assert.include(html, 'data:image/jpeg;base64,QUJD')
    assert.include(html, 'data:image/png;base64,WFla')
    assert.include(html, '1. Page screenshot (tab 0)')
    assert.include(html, '2. zoom.png')
    assert.include(html, '3. Details')
    assert.include(html, '#1 422')
    // user/page text is escaped, never injected as markup
    assert.include(html, 'x=1&amp;y=&lt;2&gt;')
    assert.include(html, '&lt;script&gt;alert(1)&lt;/script&gt;')
    assert.notInclude(html, '<script>alert(1)')
  })

  test('omits the notes panel when there are no notes', ({ assert }) => {
    const html = buildEvidenceHtml({ images: [{ label: 'shot', base64: 'QUJD' }] })
    assert.notInclude(html, 'Details')
    assert.include(html, 'QA evidence')
  })

  test('normalizes notes and escapes html', ({ assert }) => {
    assert.deepEqual(normalizeNotes(['a\nb', 'c  ']), ['a', 'b', 'c'])
    assert.deepEqual(normalizeNotes('single'), ['single'])
    assert.deepEqual(normalizeNotes(undefined), [])
    assert.equal(
      escapeHtml(`<a href="x">'&'</a>`),
      '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;'
    )
  })
})
