import { readFile } from 'node:fs/promises'
import path from 'node:path'

export interface EvidenceUploaderOptions {
  apiKey?: string
  /** Optional auto-delete after N seconds (imgbb `expiration`, 60..15552000). */
  expirationSeconds?: number
  endpoint?: string
  fetchImpl?: typeof fetch
}

interface ImgbbResponse {
  success?: boolean
  status?: number
  data?: { url?: string; display_url?: string; url_viewer?: string }
  error?: { message?: string }
}

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp'])

export function isHttpUrl(value: string | undefined | null): value is string {
  return typeof value === 'string' && /^https?:\/\/\S+$/i.test(value.trim())
}

export function isLocalImagePath(value: string | undefined | null): value is string {
  const v = typeof value === 'string' ? value.trim() : ''
  if (!v || /^https?:\/\//i.test(v)) {
    return false
  }
  return IMAGE_EXTENSIONS.has(path.extname(v).toLowerCase())
}

/**
 * Uploads failure screenshots to imgbb (https://api.imgbb.com/) so the Google
 * Sheet `Evidence` column holds a clickable image URL instead of a local
 * `.zip` trace path. Configure with `IMGBB_API_KEY`.
 */
export class EvidenceUploaderService {
  private readonly apiKey: string
  private readonly endpoint: string
  private readonly expirationSeconds?: number
  private readonly fetchImpl: typeof fetch

  constructor(options: EvidenceUploaderOptions = {}) {
    this.apiKey = (options.apiKey ?? '').trim()
    this.endpoint = options.endpoint ?? 'https://api.imgbb.com/1/upload'
    this.expirationSeconds = options.expirationSeconds
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  get isConfigured(): boolean {
    return Boolean(this.apiKey)
  }

  /** Upload a base64-encoded image (no `data:` prefix) and return its direct URL. */
  async uploadBase64(imageB64: string, name: string): Promise<string> {
    if (!this.isConfigured) {
      throw new Error('Evidence upload is not configured (set IMGBB_API_KEY in qa-worker/.env).')
    }
    const url = new URL(this.endpoint)
    url.searchParams.set('key', this.apiKey)
    if (this.expirationSeconds) {
      url.searchParams.set('expiration', String(this.expirationSeconds))
    }

    const form = new FormData()
    form.set('image', imageB64.replace(/^data:image\/\w+;base64,/, ''))
    form.set('name', this.safeName(name))

    const response = await this.fetchImpl(url.toString(), { method: 'POST', body: form })
    const text = await response.text()
    let parsed: ImgbbResponse
    try {
      parsed = JSON.parse(text) as ImgbbResponse
    } catch {
      throw new Error(`imgbb upload returned non-JSON (${response.status}): ${text.slice(0, 120)}`)
    }
    const link = parsed.data?.url ?? parsed.data?.display_url
    if (!response.ok || !parsed.success || !link) {
      throw new Error(
        `imgbb upload failed (${response.status}): ${parsed.error?.message ?? text.slice(0, 120)}`
      )
    }
    return link
  }

  /** Upload a local image file (jpg/png/...) and return its direct URL. */
  async uploadFile(filePath: string, name?: string): Promise<string> {
    if (!isLocalImagePath(filePath)) {
      throw new Error(`Not an image file: ${filePath}`)
    }
    const buffer = await readFile(filePath)
    return this.uploadBase64(
      buffer.toString('base64'),
      name ?? path.basename(filePath, path.extname(filePath))
    )
  }

  private safeName(name: string): string {
    return name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'qa-evidence'
  }
}
