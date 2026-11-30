import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildOrbiEvent, forwardErrorToOrbi, parseOrbiDsn, parseStack } from '../server/utils/orbiErrorForwarding'

const report = {
  source: 'server' as const,
  severity: 'fatal' as const,
  message: 'TypeError: Cannot read properties of undefined',
  stack: 'TypeError: Cannot read properties of undefined\n    at loadInvoice (/app/.output/server/chunks/billing.mjs:12:7)\n    at async handler (/app/node_modules/h3/dist/index.mjs:40:3)',
  path: '/api/admin/invoices?id=4',
  fingerprint: 'abc123',
  metadata: { statusCode: 500, userAgent: 'Mozilla/5.0' },
}

afterEach(() => vi.unstubAllGlobals())

describe('Orbi error forwarding', () => {
  it('reads the store endpoint and public key from a DSN', () => {
    expect(parseOrbiDsn('https://feb918@ingest.orbi.postmelo.ch/9')).toEqual({
      storeUrl: 'https://ingest.orbi.postmelo.ch/api/9/store/',
      publicKey: 'feb918',
    })
    expect(parseOrbiDsn('')).toBeNull()
    expect(parseOrbiDsn('https://ingest.orbi.postmelo.ch/9')).toBeNull()
  })

  it('turns V8 and Firefox stacks into frames, oldest first', () => {
    const frames = parseStack(`${report.stack}\nrender@https://www.antoinequarroz.ch/_nuxt/app.js:3:9`)
    expect(frames.map(frame => frame.function)).toEqual(['render', 'async handler', 'loadInvoice'])
    expect(frames[1]?.in_app).toBe(false)
    expect(frames[2]).toMatchObject({ filename: '/app/.output/server/chunks/billing.mjs', lineno: 12, colno: 7, in_app: true })
  })

  it('builds a Sentry event grouped like application_errors', () => {
    const event = buildOrbiEvent(report, { siteUrl: 'https://www.antoinequarroz.ch', release: '1.2.3', now: new Date(0) })
    expect(event).toMatchObject({
      platform: 'node',
      level: 'fatal',
      release: '1.2.3',
      fingerprint: ['server', 'abc123'],
      request: { url: 'https://www.antoinequarroz.ch/api/admin/invoices?id=4' },
      extra: { statusCode: 500 },
      exception: { values: [{ type: 'TypeError', value: 'Cannot read properties of undefined' }] },
    })
    expect(event.event_id).toMatch(/^[0-9a-f]{32}$/)
  })

  it('posts to Orbi when a DSN is configured and never throws', async () => {
    vi.stubGlobal('useRuntimeConfig', () => ({ orbiDsn: 'https://key9@ingest.orbi.postmelo.ch/9', public: { siteUrl: 'https://www.antoinequarroz.ch' } }))
    const fetcher = vi.fn(async () => new Response('{}', { status: 200 }))
    await expect(forwardErrorToOrbi(report, fetcher as unknown as typeof fetch)).resolves.toBe(true)
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://ingest.orbi.postmelo.ch/api/9/store/')
    expect((init.headers as Record<string, string>)['x-sentry-auth']).toContain('sentry_key=key9')

    const failing = vi.fn(async () => { throw new Error('offline') })
    await expect(forwardErrorToOrbi(report, failing as unknown as typeof fetch)).resolves.toBe(false)
  })

  it('stays silent without a DSN', async () => {
    vi.stubGlobal('useRuntimeConfig', () => ({ orbiDsn: '', public: {} }))
    const fetcher = vi.fn()
    await expect(forwardErrorToOrbi(report, fetcher as unknown as typeof fetch)).resolves.toBe(false)
    expect(fetcher).not.toHaveBeenCalled()
  })
})
