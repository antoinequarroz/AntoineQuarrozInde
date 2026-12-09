import { describe, expect, it, vi } from 'vitest'

vi.stubGlobal('createBoundedRateLimiter', () => ({ isAllowed: () => true }))
vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)

const { isCrawlerUserAgent } = await import('../server/api/client-error.post')

describe('client error reports from crawlers', () => {
  it('recognises the crawlers seen in Orbi', () => {
    expect(isCrawlerUserAgent('Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)')).toBe(true)
    expect(isCrawlerUserAgent('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/116.0.1938.76 Safari/537.36')).toBe(true)
    expect(isCrawlerUserAgent('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)')).toBe(true)
  })

  it('keeps reports from real browsers', () => {
    expect(isCrawlerUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15')).toBe(false)
    expect(isCrawlerUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148')).toBe(false)
    expect(isCrawlerUserAgent(undefined)).toBe(false)
  })
})
