import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from '@japa/runner'
import {
  EvidenceUploaderService,
  isHttpUrl,
  isLocalImagePath,
} from '#services/evidence_uploader_service'

test.group('EvidenceUploaderService', () => {
  test('classifies evidence values', ({ assert }) => {
    assert.isTrue(isHttpUrl('https://i.ibb.co/abc/tc-03.jpg'))
    assert.isFalse(isHttpUrl('C:\\qa\\traces\\run-fail.zip'))
    assert.isTrue(isLocalImagePath('C:\\qa\\logs\\latest-snapshot.jpg'))
    assert.isFalse(isLocalImagePath('C:\\qa\\traces\\run-fail.zip'))
    assert.isFalse(isLocalImagePath('https://i.ibb.co/abc/x.png'))
  })

  test('uploads base64 and local files to imgbb and returns the direct URL', async ({ assert }) => {
    const calls: { url: string; image: string; name: string }[] = []
    const uploader = new EvidenceUploaderService({
      apiKey: 'k123',
      expirationSeconds: 600,
      fetchImpl: async (input, init) => {
        const form = init?.body as FormData
        calls.push({
          url: String(input),
          image: String(form.get('image')),
          name: String(form.get('name')),
        })
        return new Response(
          JSON.stringify({ success: true, status: 200, data: { url: 'https://i.ibb.co/x/e.jpg' } }),
          { status: 200 }
        )
      },
    })
    assert.isTrue(uploader.isConfigured)

    const url = await uploader.uploadBase64('data:image/jpeg;base64,QUJD', 'TC-03 fail')
    assert.equal(url, 'https://i.ibb.co/x/e.jpg')
    assert.include(calls[0].url, 'key=k123')
    assert.include(calls[0].url, 'expiration=600')
    assert.equal(calls[0].image, 'QUJD')
    assert.equal(calls[0].name, 'TC-03_fail')

    const dir = await mkdtemp(path.join(os.tmpdir(), 'evidence-test-'))
    try {
      const file = path.join(dir, 'shot.jpg')
      await writeFile(file, Buffer.from('XYZ'))
      await uploader.uploadFile(file)
      assert.equal(calls[1].image, Buffer.from('XYZ').toString('base64'))
      assert.equal(calls[1].name, 'shot')
      await assert.rejects(() => uploader.uploadFile(path.join(dir, 'trace.zip')))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('surfaces imgbb errors and missing key', async ({ assert }) => {
    const failing = new EvidenceUploaderService({
      apiKey: 'bad',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ success: false, error: { message: 'Invalid API v1 key.' } }),
          {
            status: 400,
          }
        ),
    })
    await assert.rejects(() => failing.uploadBase64('QUJD', 'x'), /Invalid API v1 key/)
    await assert.rejects(
      () => new EvidenceUploaderService({}).uploadBase64('QUJD', 'x'),
      /IMGBB_API_KEY/
    )
  })
})
