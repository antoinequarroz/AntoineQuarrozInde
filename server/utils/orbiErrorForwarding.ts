import { randomUUID } from 'node:crypto'

// Orbi (orbi.postmelo.ch) reçoit les erreurs au format Sentry, hébergé en Suisse.
// On envoie depuis le serveur seulement : aucune dépendance, aucun appel du
// navigateur, et la copie Supabase + l'alerte e-mail continuent comme avant.

export interface OrbiErrorReport {
  source: 'client' | 'server'
  severity: 'warning' | 'error' | 'fatal'
  message: string
  stack: string | null
  path: string | null
  fingerprint: string
  metadata?: Record<string, unknown>
}

interface ParsedDsn { storeUrl: string, publicKey: string }

interface StackFrame { function?: string, filename: string, lineno?: number, colno?: number, in_app: boolean }

export function parseOrbiDsn(dsn: string): ParsedDsn | null {
  try {
    const url = new URL(dsn)
    const projectId = url.pathname.replace(/^\/+|\/+$/g, '')
    if (!url.username || !/^\d+$/.test(projectId) || !['https:', 'http:'].includes(url.protocol)) return null
    return { storeUrl: `${url.protocol}//${url.host}/api/${projectId}/store/`, publicKey: url.username }
  }
  catch {
    return null
  }
}

const V8_FRAME = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/
const GECKO_FRAME = /^\s*(.*?)@(.+?):(\d+):(\d+)$/

/** Lignes de pile V8 et Firefox/Safari → frames Sentry (la plus ancienne d'abord). */
export function parseStack(stack: string | null): StackFrame[] {
  if (!stack) return []
  const frames: StackFrame[] = []
  for (const line of stack.split('\n').slice(0, 60)) {
    const match = V8_FRAME.exec(line) || GECKO_FRAME.exec(line)
    if (!match) continue
    const [, fn, filename, lineno, colno] = match
    if (!filename) continue
    frames.push({
      function: fn?.trim() || undefined,
      filename,
      lineno: Number(lineno),
      colno: Number(colno),
      in_app: !filename.includes('node_modules') && !filename.startsWith('node:'),
    })
  }
  return frames.reverse()
}

function errorType(message: string) {
  const match = /^([A-Z][A-Za-z]*(?:Error|Exception)):\s/.exec(message)
  return match?.[1] || 'Error'
}

export function buildOrbiEvent(report: OrbiErrorReport, options: { siteUrl: string, release?: string, now?: Date }) {
  const type = errorType(report.message)
  const value = type === 'Error' ? report.message : report.message.slice(type.length + 2)
  const frames = parseStack(report.stack)
  const { userAgent, ...extra } = report.metadata || {}
  return {
    event_id: randomUUID().replaceAll('-', ''),
    timestamp: (options.now || new Date()).getTime() / 1000,
    platform: report.source === 'client' ? 'javascript' : 'node',
    level: report.severity,
    logger: report.source,
    environment: 'production',
    release: options.release && options.release !== 'development' ? options.release : undefined,
    transaction: report.path || undefined,
    tags: { source: report.source },
    // Même regroupement que la table application_errors.
    fingerprint: [report.source, report.fingerprint],
    request: report.path ? { url: new URL(report.path, options.siteUrl).toString() } : undefined,
    contexts: typeof userAgent === 'string' ? { browser: { name: userAgent } } : undefined,
    extra,
    exception: { values: [{ type, value, stacktrace: frames.length ? { frames } : undefined }] },
  }
}

export async function forwardErrorToOrbi(report: OrbiErrorReport, fetcher: typeof fetch = fetch) {
  const config = useRuntimeConfig()
  const target = parseOrbiDsn(String(config.orbiDsn || ''))
  if (!target) return false
  try {
    const event = buildOrbiEvent(report, {
      siteUrl: String(config.public.siteUrl || 'https://www.antoinequarroz.ch'),
      release: process.env.APP_VERSION,
    })
    const response = await fetcher(target.storeUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-sentry-auth': `Sentry sentry_version=7, sentry_client=antoinequarroz/1.0, sentry_key=${target.publicKey}`,
      },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(5_000),
    })
    return response.ok
  }
  catch {
    // Orbi injoignable : la copie Supabase et l'alerte e-mail suffisent.
    return false
  }
}
