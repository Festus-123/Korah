import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import WebSocket from 'ws'
import {
  parseNebulaMessage,
  serializeWorkerMessage,
  type NebulaToWorkerMessage,
  type WorkerToNebulaMessage,
} from '#types/protocol'

export interface NebulaWsOptions {
  wsUrl: string
  token?: string
  workerId?: string
  heartbeatMs?: number
  maxReconnectMs?: number
  onMessage: (message: NebulaToWorkerMessage) => void
  onStatusChange?: (connected: boolean, reason?: string) => void
  onLog?: (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void
}

export interface DocUploadResult {
  docId?: string
  summary?: string
  raw: unknown
}

export function deriveNebulaHttpBaseUrl(wsUrl: string): string {
  const parsed = new URL(wsUrl)
  parsed.protocol = parsed.protocol === 'wss:' ? 'https:' : 'http:'
  parsed.pathname = parsed.pathname.replace(/\/qa-worker\/?$/, '')
  parsed.search = ''
  parsed.hash = ''
  return parsed.toString().replace(/\/$/, '')
}

export class NebulaWsService {
  private socket: WebSocket | null = null
  private heartbeatTimer: NodeJS.Timeout | null = null
  private reconnectTimer: NodeJS.Timeout | null = null
  private reconnectAttempts = 0
  private manuallyClosed = false
  private lastReadyPayload: WorkerToNebulaMessage | null = null

  private readonly workerId: string
  private readonly heartbeatMs: number
  private readonly maxReconnectMs: number

  constructor(private readonly options: NebulaWsOptions) {
    this.workerId = options.workerId ?? 'local-qa-worker'
    this.heartbeatMs = options.heartbeatMs ?? 25_000
    this.maxReconnectMs = options.maxReconnectMs ?? 30_000
  }

  get isConnected(): boolean {
    return Boolean(this.socket && this.socket.readyState === WebSocket.OPEN)
  }

  async connect(initialReady?: WorkerToNebulaMessage): Promise<void> {
    if (!this.options.wsUrl) {
      throw new Error('Nebula WebSocket URL is not configured (set --nebula-url or QA_NEBULA_URL).')
    }
    if (initialReady) {
      this.lastReadyPayload = initialReady
    }
    if (this.isConnected) {
      return
    }

    this.manuallyClosed = false
    const url = new URL(this.options.wsUrl)
    if (!url.searchParams.has('workerId')) {
      url.searchParams.set('workerId', this.workerId)
    }

    const headers: Record<string, string> = {}
    if (this.options.token) {
      headers['Authorization'] = `Bearer ${this.options.token}`
      headers['X-API-Key'] = this.options.token
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false
      const ws = new WebSocket(url.toString(), { headers })
      this.socket = ws

      ws.once('open', () => {
        settled = true
        this.reconnectAttempts = 0
        this.startHeartbeat()
        this.options.onStatusChange?.(true)
        if (this.lastReadyPayload) {
          this.send(this.lastReadyPayload)
        }
        resolve()
      })

      ws.on('message', (data) => {
        const raw = typeof data === 'string' ? data : data.toString('utf8')
        const parsed = parseNebulaMessage(raw)
        if (!parsed) {
          this.options.onLog?.(
            'WARN',
            `Ignored unrecognized Nebula WS payload: ${raw.slice(0, 120)}`
          )
          return
        }
        if (parsed.type === 'PONG') {
          return
        }
        this.options.onMessage(parsed)
      })

      ws.on('close', (code, reason) => {
        this.stopHeartbeat()
        this.socket = null
        const reasonText = reason.toString('utf8') || `code ${code}`
        this.options.onStatusChange?.(false, reasonText)
        if (!this.manuallyClosed) {
          this.scheduleReconnect()
        }
      })

      ws.on('error', (error) => {
        if (!settled) {
          settled = true
          reject(error)
        } else {
          this.options.onLog?.('WARN', `Nebula WebSocket error: ${error.message}`)
        }
      })
    })
  }

  send(message: WorkerToNebulaMessage): boolean {
    if (message.type === 'WORKER_READY') {
      this.lastReadyPayload = message
    }
    if (!this.isConnected || !this.socket) {
      return false
    }
    this.socket.send(serializeWorkerMessage(message))
    return true
  }

  async uploadDocument(filePathOrUrl: string): Promise<DocUploadResult> {
    if (!this.options.wsUrl) {
      throw new Error('Nebula URL is required to upload reference documents.')
    }

    const baseUrl = deriveNebulaHttpBaseUrl(this.options.wsUrl)
    const headers: Record<string, string> = {}
    if (this.options.token) {
      headers['Authorization'] = `Bearer ${this.options.token}`
      headers['X-API-Key'] = this.options.token
    }

    const isHttpUrl = /^https?:\/\//i.test(filePathOrUrl.trim())
    if (isHttpUrl) {
      const response = await fetch(`${baseUrl}/qa/docs`, {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ url: filePathOrUrl.trim() }),
      })
      if (!response.ok) {
        const detail = await this.readHttpErrorDetail(response)
        throw new Error(
          `Nebula /qa/docs rejected URL (${response.status} ${response.statusText})${detail ? `: ${detail}` : ''}`
        )
      }
      const raw = (await response.json()) as { docId?: string; summary?: string }
      return { docId: raw.docId, summary: raw.summary, raw }
    }

    const resolvedPath = path.resolve(filePathOrUrl)
    const info = await stat(resolvedPath)
    if (!info.isFile()) {
      throw new Error(`Document path is not a file: ${resolvedPath}`)
    }

    const bytes = await readFile(resolvedPath)
    const form = new FormData()
    form.append('file', new Blob([bytes]), path.basename(resolvedPath))

    const response = await fetch(`${baseUrl}/qa/docs`, {
      method: 'POST',
      headers,
      body: form,
    })

    if (!response.ok) {
      const detail = await this.readHttpErrorDetail(response)
      throw new Error(
        `Nebula /qa/docs upload failed (${response.status} ${response.statusText})${detail ? `: ${detail}` : ''}`
      )
    }
    const raw = (await response.json()) as { docId?: string; summary?: string }
    return { docId: raw.docId, summary: raw.summary, raw }
  }

  async disconnect(): Promise<void> {
    this.manuallyClosed = true
    this.stopHeartbeat()
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (!this.socket) {
      return
    }
    const ws = this.socket
    this.socket = null
    await new Promise<void>((resolve) => {
      if (ws.readyState === WebSocket.CLOSED) {
        resolve()
        return
      }
      ws.once('close', () => resolve())
      ws.close(1000, 'Worker exiting')
      setTimeout(() => {
        ws.terminate()
        resolve()
      }, 1000).unref()
    })
  }

  private async readHttpErrorDetail(response: Response): Promise<string> {
    try {
      const text = await response.text()
      if (!text) {
        return ''
      }
      const parsed = JSON.parse(text) as { detail?: string; message?: string }
      return parsed.detail ?? parsed.message ?? text.slice(0, 200)
    } catch {
      return ''
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat()
    this.heartbeatTimer = setInterval(() => {
      this.send({ type: 'PING', ts: Date.now() })
    }, this.heartbeatMs)
    this.heartbeatTimer.unref()
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.manuallyClosed) {
      return
    }
    const delay = Math.min(1000 * 2 ** this.reconnectAttempts, this.maxReconnectMs)
    this.reconnectAttempts += 1
    this.options.onLog?.(
      'WARN',
      `Nebula WS disconnected. Reconnecting in ${Math.round(delay / 1000)}s...`
    )
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (this.manuallyClosed) {
        return
      }
      void this.connect().catch((error: unknown) => {
        const msg = error instanceof Error ? error.message : String(error)
        this.options.onLog?.('WARN', `Reconnect attempt failed: ${msg}`)
        this.scheduleReconnect()
      })
    }, delay)
    this.reconnectTimer.unref()
  }
}
