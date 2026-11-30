import { randomBytes } from 'node:crypto'
import { parseOrbiDsn } from './orbiErrorForwarding'

// Temps de réponse des routes /api envoyés à Orbi (onglet API), au format
// « transaction » de Sentry. Ils partent par lots, hors du chemin de la
// requête : une réponse n'attend jamais Orbi.

export interface OrbiRequestTiming {
  method: string
  path: string
  statusCode: number
  startedAt: number
  endedAt: number
}

const MAX_BATCH = 50
const FLUSH_DELAY_MS = 10_000
// Les contrôles de santé (moniteur toutes les minutes) noieraient les vraies routes.
const IGNORED_PATHS = new Set(['/api/health'])

export function shouldTrackRequest(path: string | undefined): path is string {
  if (!path) return false
  const pathname = path.split('?')[0] || ''
  return pathname.startsWith('/api/') && !IGNORED_PATHS.has(pathname.replace(/\/$/, ''))
}

export function envelopeUrl(dsn: string) {
  const target = parseOrbiDsn(dsn)
  if (!target) return null
  return { url: target.storeUrl.replace(/\/store\/$/, '/envelope/'), publicKey: target.publicKey }
}

function traceStatus(statusCode: number) {
  if (statusCode < 400) return 'ok'
  if (statusCode >= 500) return 'internal_error'
  if (statusCode === 404) return 'not_found'
  if (statusCode === 401) return 'unauthenticated'
  if (statusCode === 403) return 'permission_denied'
  return 'invalid_argument'
}

export function buildOrbiTransaction(timing: OrbiRequestTiming, release?: string) {
  const method = timing.method.toUpperCase()
  const pathname = timing.path.split('?')[0] || '/'
  return {
    type: 'transaction',
    event_id: randomBytes(16).toString('hex'),
    platform: 'node',
    environment: 'production',
    release: release && release !== 'development' ? release : undefined,
    transaction: `${method} ${pathname}`,
    transaction_info: { source: 'url' },
    start_timestamp: timing.startedAt / 1000,
    timestamp: timing.endedAt / 1000,
    contexts: {
      trace: {
        trace_id: randomBytes(16).toString('hex'),
        span_id: randomBytes(8).toString('hex'),
        op: 'http.server',
        status: traceStatus(timing.statusCode),
        data: { 'http.request.method': method, 'http.response.status_code': timing.statusCode },
      },
      response: { status_code: timing.statusCode },
    },
    spans: [],
  }
}

export function buildEnvelope(transactions: ReturnType<typeof buildOrbiTransaction>[], now = new Date()) {
  const lines = [JSON.stringify({ sent_at: now.toISOString() })]
  for (const transaction of transactions) {
    lines.push(JSON.stringify({ type: 'transaction' }), JSON.stringify(transaction))
  }
  return `${lines.join('\n')}\n`
}

export function createOrbiTransactionQueue(options: {
  dsn: string
  release?: string
  fetcher?: typeof fetch
  flushDelayMs?: number
}) {
  const target = envelopeUrl(options.dsn)
  const fetcher = options.fetcher || fetch
  const delay = options.flushDelayMs ?? FLUSH_DELAY_MS
  let pending: ReturnType<typeof buildOrbiTransaction>[] = []
  let timer: ReturnType<typeof setTimeout> | null = null

  async function flush() {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (!target || !pending.length) return false
    const batch = pending
    pending = []
    try {
      const response = await fetcher(target.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-sentry-envelope',
          'x-sentry-auth': `Sentry sentry_version=7, sentry_client=antoinequarroz/1.0, sentry_key=${target.publicKey}`,
        },
        body: buildEnvelope(batch),
        signal: AbortSignal.timeout(5_000),
      })
      return response.ok
    }
    catch {
      // Orbi injoignable : on perd ce lot de mesures, rien de plus.
      return false
    }
  }

  function record(timing: OrbiRequestTiming) {
    if (!target) return
    pending.push(buildOrbiTransaction(timing, options.release))
    if (pending.length >= MAX_BATCH) {
      void flush()
      return
    }
    if (!timer) {
      timer = setTimeout(() => void flush(), delay)
      timer.unref?.()
    }
  }

  return { record, flush, get size() { return pending.length } }
}
