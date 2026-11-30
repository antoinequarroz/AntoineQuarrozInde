import { describe, expect, it, vi } from 'vitest'
import { buildEnvelope, buildOrbiTransaction, createOrbiTransactionQueue, envelopeUrl, shouldTrackRequest } from '../server/utils/orbiTransactions'

const timing = { method: 'post', path: '/api/contact?ref=x', statusCode: 201, startedAt: 1_000, endedAt: 1_250 }
const dsn = 'https://feb918@ingest.orbi.postmelo.ch/10'

describe('Orbi API timings', () => {
  it('tracks only /api routes, without the health check', () => {
    expect(shouldTrackRequest('/api/contact')).toBe(true)
    expect(shouldTrackRequest('/api/invoices/4?x=1')).toBe(true)
    expect(shouldTrackRequest('/api/health')).toBe(false)
    expect(shouldTrackRequest('/blog')).toBe(false)
    expect(shouldTrackRequest(undefined)).toBe(false)
  })

  it('reads the envelope endpoint from the DSN', () => {
    expect(envelopeUrl(dsn)).toEqual({ url: 'https://ingest.orbi.postmelo.ch/api/10/envelope/', publicKey: 'feb918' })
    expect(envelopeUrl('')).toBeNull()
  })

  it('builds a Sentry transaction Orbi can read', () => {
    const transaction = buildOrbiTransaction(timing, 'abc123')
    expect(transaction).toMatchObject({
      type: 'transaction',
      transaction: 'POST /api/contact',
      start_timestamp: 1,
      timestamp: 1.25,
      release: 'abc123',
      contexts: { trace: { op: 'http.server', status: 'ok', data: { 'http.response.status_code': 201 } }, response: { status_code: 201 } },
    })
    expect(buildOrbiTransaction({ ...timing, statusCode: 500 }, 'development')).toMatchObject({
      release: undefined,
      contexts: { trace: { status: 'internal_error' } },
    })
  })

  it('writes one envelope line per header and payload', () => {
    const lines = buildEnvelope([buildOrbiTransaction(timing)], new Date(0)).trim().split('\n')
    expect(lines).toHaveLength(3)
    expect(JSON.parse(lines[0]!)).toEqual({ sent_at: '1970-01-01T00:00:00.000Z' })
    expect(JSON.parse(lines[1]!)).toEqual({ type: 'transaction' })
  })

  it('sends batched timings and never throws when Orbi is down', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }))
    const queue = createOrbiTransactionQueue({ dsn, fetcher, flushDelayMs: 60_000 })
    queue.record(timing)
    queue.record(timing)
    expect(await queue.flush()).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [url, init] = fetcher.mock.calls[0]!
    expect(url).toBe('https://ingest.orbi.postmelo.ch/api/10/envelope/')
    expect(init.headers['x-sentry-auth']).toContain('sentry_key=feb918')
    expect(String(init.body).trim().split('\n')).toHaveLength(5)

    const failing = createOrbiTransactionQueue({ dsn, fetcher: vi.fn().mockRejectedValue(new Error('down')), flushDelayMs: 60_000 })
    failing.record(timing)
    expect(await failing.flush()).toBe(false)
    expect(failing.size).toBe(0)
  })
})
