/**
 * Builds the HTML for a composite evidence image: one picture a reviewer can open
 * from the Sheet's Evidence link that shows
 *   1. a header (test ID, verdict, page URL, time),
 *   2. the real page screenshot(s), each labelled,
 *   3. an optional notes panel (what went wrong: request log, values, expected vs actual).
 * The HTML is rendered to a JPEG by CdpBrowserService.renderHtmlToJpeg().
 */

export interface EvidenceImage {
  /** Caption shown above the image, e.g. "Page screenshot - tab 0". */
  label: string
  /** Base64 image data without the data: prefix. */
  base64: string
  /** MIME type, default image/jpeg. */
  mime?: string
}

export interface EvidenceComposition {
  testId?: string
  verdict?: string
  pageUrl?: string
  pageTitle?: string
  capturedAt?: string
  images: EvidenceImage[]
  /** Free-text notes; each entry becomes one line (a string with newlines is split). */
  notes?: string[]
}

const VERDICT_COLORS: Record<string, string> = {
  PASS: '#16A34A',
  FAIL: '#DC2626',
  BLOCKED: '#D97706',
  ABORTED: '#64748B',
  INTERVENED: '#D97706',
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Split notes into display lines; drops empty trailing lines. */
export function normalizeNotes(notes?: string[] | string): string[] {
  if (!notes) return []
  const list = Array.isArray(notes) ? notes : [notes]
  return list
    .flatMap((n) => String(n).split(/\r?\n/))
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l, i, arr) => l.length > 0 || (i > 0 && i < arr.length - 1))
}

export function buildEvidenceHtml(c: EvidenceComposition): string {
  const verdict = (c.verdict || '').toUpperCase()
  const color = VERDICT_COLORS[verdict] || '#334155'
  const notes = normalizeNotes(c.notes)
  const meta = [
    c.pageUrl
      ? `<div class="row"><span class="k">URL</span><span class="v mono">${escapeHtml(c.pageUrl)}</span></div>`
      : '',
    c.pageTitle
      ? `<div class="row"><span class="k">Title</span><span class="v">${escapeHtml(c.pageTitle)}</span></div>`
      : '',
    `<div class="row"><span class="k">Captured</span><span class="v mono">${escapeHtml(c.capturedAt || new Date().toISOString())}</span></div>`,
  ].join('')

  const images = c.images
    .map(
      (img, i) => `
      <section class="shot">
        <div class="cap">${i + 1}. ${escapeHtml(img.label)}</div>
        <img src="data:${img.mime || 'image/jpeg'};base64,${img.base64}" alt="${escapeHtml(img.label)}">
      </section>`
    )
    .join('')

  const notesBlock = notes.length
    ? `<section class="notes"><div class="cap">${c.images.length + 1}. Details</div><pre>${notes
        .map((l) => escapeHtml(l))
        .join('\n')}</pre></section>`
    : ''

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
  *{box-sizing:border-box} body{margin:0;background:#F1F5F9;font:15px/1.45 "Segoe UI",Roboto,Arial,sans-serif;color:#0F172A}
  header{background:#0F172A;color:#fff;padding:18px 24px;display:flex;align-items:center;gap:16px}
  header h1{margin:0;font-size:22px} .badge{background:${color};color:#fff;border-radius:6px;padding:4px 12px;font-weight:700;font-size:14px;letter-spacing:.04em}
  .meta{background:#fff;border-bottom:1px solid #E2E8F0;padding:12px 24px}
  .row{display:flex;gap:12px;padding:2px 0} .k{width:80px;color:#64748B;font-weight:600;flex:none} .v{word-break:break-all}
  .mono{font-family:Consolas,"Courier New",monospace;font-size:14px}
  main{padding:16px 24px 24px} section{background:#fff;border:1px solid #E2E8F0;border-radius:8px;margin-top:16px;overflow:hidden}
  .cap{background:#F8FAFC;border-bottom:1px solid #E2E8F0;padding:8px 14px;font-weight:600;color:#334155}
  .shot img{display:block;width:100%;height:auto}
  pre{margin:0;padding:14px 16px;font:14px/1.5 Consolas,"Courier New",monospace;white-space:pre-wrap;word-break:break-word}
  </style></head><body>
  <header><h1>${escapeHtml(c.testId || 'QA evidence')}</h1>${verdict ? `<span class="badge">${escapeHtml(verdict)}</span>` : ''}</header>
  <div class="meta">${meta}</div>
  <main>${images}${notesBlock}</main>
  </body></html>`
}
