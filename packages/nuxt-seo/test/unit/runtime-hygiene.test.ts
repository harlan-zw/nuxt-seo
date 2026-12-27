import { describe, expect, it, vi } from 'vitest'
import {
  checkAnonymousSetCookie,
  checkPayloadTooHeavy,
  checkSoft404Response,
  createRuntimeHygieneMonitor,
  getSoft404ProbePath,
  PAYLOAD_SIZE_LIMIT_BYTES,
  probeSiteSoft404,
} from '../../src/runtime/server/utils/runtime-hygiene'

describe('anonymous set-cookie hygiene check', () => {
  it('warns on publicly cacheable 2xx HTML with Set-Cookie and never leaks cookie values', () => {
    const finding = checkAnonymousSetCookie({
      path: '/blog?page=2',
      status: 200,
      contentType: 'text/html; charset=utf-8',
      cacheControl: 'public, max-age=3600',
      setCookie: [
        'session_id=super-secret-token-value; Path=/; HttpOnly; Secure',
        'theme=dark-secret; Path=/',
        'session_id=duplicate-secret; Path=/',
      ],
    })
    expect(finding).toBeDefined()
    expect(finding?._tag).toBe('AnonymousSetCookie')
    expect(finding?.path).toBe('/blog')
    expect(finding?.cookieNames).toEqual(['session_id', 'theme'])
    expect(finding?.message).toContain('session_id, theme')
    expect(finding?.message).not.toContain('super-secret-token-value')
    expect(finding?.message).not.toContain('dark-secret')
  })

  it('splits combined Set-Cookie header strings without breaking Expires dates', () => {
    const finding = checkAnonymousSetCookie({
      path: '/',
      status: 200,
      contentType: 'text/html',
      cacheControl: 's-maxage=600, stale-while-revalidate=60',
      setCookie: 'a=1; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Path=/, b=secret-2; Path=/',
    })
    expect(finding?.cookieNames).toEqual(['a', 'b'])
    expect(finding?.message).not.toContain('secret-2')
  })

  it.each([
    ['private cache-control', { status: 200, contentType: 'text/html', cacheControl: 'private, max-age=60', setCookie: 'a=1' }],
    ['no-store with public', { status: 200, contentType: 'text/html', cacheControl: 'public, no-store', setCookie: 'a=1' }],
    ['zero s-maxage', { status: 200, contentType: 'text/html', cacheControl: 's-maxage=0', setCookie: 'a=1' }],
    ['max-age without public or s-maxage', { status: 200, contentType: 'text/html', cacheControl: 'max-age=60', setCookie: 'a=1' }],
    ['missing cache-control', { status: 200, contentType: 'text/html', cacheControl: undefined, setCookie: 'a=1' }],
    ['missing set-cookie', { status: 200, contentType: 'text/html', cacheControl: 'public, max-age=60', setCookie: undefined }],
    ['non-2xx status', { status: 302, contentType: 'text/html', cacheControl: 'public, max-age=60', setCookie: 'a=1' }],
    ['non-HTML response', { status: 200, contentType: 'application/json', cacheControl: 'public, max-age=60', setCookie: 'a=1' }],
  ])('stays silent for %s', (_label, input) => {
    expect(checkAnonymousSetCookie({ path: '/', ...input })).toBeUndefined()
  })
})

describe('__NUXT_DATA__ payload size check', () => {
  it('enforces the 100 KB byte boundary and measures UTF-8 bytes accurately', () => {
    const atLimit = `<script type="application/json" data-nuxt-data="nuxt-app" id="__NUXT_DATA__">${'a'.repeat(PAYLOAD_SIZE_LIMIT_BYTES)}</script>`
    expect(checkPayloadTooHeavy({ path: '/', status: 200, contentType: 'text/html', html: atLimit })).toBeUndefined()

    const overLimit = `<script id='__NUXT_DATA__' type="application/json">${'a'.repeat(PAYLOAD_SIZE_LIMIT_BYTES + 1)}</script>`
    const finding = checkPayloadTooHeavy({ path: '/products?sort=asc', status: 200, contentType: 'text/html; charset=utf-8', html: overLimit })
    expect(finding?._tag).toBe('PayloadTooHeavy')
    expect(finding?.path).toBe('/products')
    expect(finding?.bytes).toBe(PAYLOAD_SIZE_LIMIT_BYTES + 1)
    expect(finding?.message).toContain('101 KB')

    // Multi-byte UTF-8 characters (3 bytes each): 35,000 chars = 105,000 bytes > 102,400 bytes.
    const utf8Heavy = `<script id="__NUXT_DATA__">${'あ'.repeat(35_000)}</script>`
    const utf8Finding = checkPayloadTooHeavy({ path: '/jp', status: 200, contentType: 'text/html', html: utf8Heavy })
    expect(utf8Finding?.bytes).toBe(105_000)
  })

  it.each([
    ['no __NUXT_DATA__ script', { status: 200, contentType: 'text/html', html: '<html><body>Hello</body></html>' }],
    ['non-2xx status', { status: 500, contentType: 'text/html', html: `<script id="__NUXT_DATA__">${'a'.repeat(PAYLOAD_SIZE_LIMIT_BYTES + 100)}</script>` }],
    ['non-HTML response', { status: 200, contentType: 'application/json', html: `<script id="__NUXT_DATA__">${'a'.repeat(PAYLOAD_SIZE_LIMIT_BYTES + 100)}</script>` }],
  ])('stays silent for %s', (_label, input) => {
    expect(checkPayloadTooHeavy({ path: '/', ...input })).toBeUndefined()
  })
})

describe('site soft-404 check', () => {
  it('warns when a nonexistent path returns 2xx without noindex', () => {
    const finding = checkSoft404Response({
      path: '/__nuxt-seo-404-probe__',
      status: 200,
      xRobotsTag: 'index, follow',
      html: '<html><head><meta name="robots" content="index, follow"></head><body>Not found</body></html>',
    })
    expect(finding?._tag).toBe('SiteSoft404')
    expect(finding?.status).toBe(200)
    expect(finding?.message).toContain('HTTP 200')
    expect(finding?.message).toContain('noindex')
  })

  it('does not confuse noimageindex or non-robots meta tags with noindex', () => {
    expect(checkSoft404Response({
      path: '/__nuxt-seo-404-probe__',
      status: 200,
      xRobotsTag: 'noimageindex',
      html: '<html><head><meta name="description" content="noindex"></head></html>',
    })?._tag).toBe('SiteSoft404')
  })

  it.each([
    ['HTTP 404', { status: 404 }],
    ['HTTP 410', { status: 410 }],
    ['HTTP 302 redirect', { status: 302 }],
    ['X-Robots-Tag: noindex', { status: 200, xRobotsTag: 'noindex, nofollow' }],
    ['X-Robots-Tag: none', { status: 200, xRobotsTag: 'NONE' }],
    ['meta robots noindex', { status: 200, html: '<meta name="robots" content="noindex, nofollow">' }],
    ['meta robots reversed attributes and single quotes', { status: 200, html: '<meta content=\'none\' NAME=\'robots\'>' }],
  ])('stays silent for %s', (_label, input) => {
    expect(checkSoft404Response({ path: '/__nuxt-seo-404-probe__', ...input })).toBeUndefined()
  })

  it('probes respecting baseURL, skips body reads on 404, and fails silently on errors or timeouts', async () => {
    expect(getSoft404ProbePath('/app/')).toBe('/app/__nuxt-seo-404-probe__')
    expect(getSoft404ProbePath('/')).toBe('/__nuxt-seo-404-probe__')

    const readBody404 = vi.fn(async () => '<html></html>')
    const fetch404 = vi.fn(async () => ({ status: 404, headers: new Headers(), text: readBody404 }))
    expect(await probeSiteSoft404({ baseURL: '/app/', fetch: fetch404 })).toBeUndefined()
    expect(fetch404).toHaveBeenCalledWith('/app/__nuxt-seo-404-probe__', expect.any(AbortSignal))
    expect(readBody404).not.toHaveBeenCalled()

    const soft404 = await probeSiteSoft404({
      baseURL: '/app/',
      fetch: async () => ({ status: 200, headers: new Headers(), text: async () => '<html><body>Catch-all</body></html>' }),
    })
    expect(soft404?._tag).toBe('SiteSoft404')

    expect(await probeSiteSoft404({
      baseURL: '/',
      fetch: async () => { throw new Error('network error') },
    })).toBeUndefined()

    expect(await probeSiteSoft404({
      baseURL: '/',
      fetch: () => new Promise(() => {}),
      timeout: 15,
    })).toBeUndefined()
  })
})

describe('runtime hygiene monitor', () => {
  it('warns once per normalized path per check and skips the soft-404 probe path', async () => {
    const warn = vi.fn()
    const monitor = createRuntimeHygieneMonitor({ baseURL: '/app/', warn, payloadLimitBytes: 10 })
    const heavyHtml = `<script id="__NUXT_DATA__">${'x'.repeat(20)}</script>`

    // Probe path is ignored.
    monitor({
      path: '/app/__nuxt-seo-404-probe__',
      status: 200,
      contentType: 'text/html',
      cacheControl: 'public, max-age=60',
      setCookie: 'a=1',
      html: heavyHtml,
    })
    expect(warn).not.toHaveBeenCalled()

    // First visit to /app/post triggers both checks once.
    monitor({
      path: '/app/post?ref=1',
      status: 200,
      contentType: 'text/html',
      cacheControl: 'public, max-age=60',
      setCookie: 'session=secret',
      html: heavyHtml,
    })
    expect(warn).toHaveBeenCalledTimes(2)

    // Second visit to same path (different query) does not warn again.
    monitor({
      path: '/app/post?ref=2',
      status: 200,
      contentType: 'text/html',
      cacheControl: 'public, max-age=60',
      setCookie: 'session=secret',
      html: heavyHtml,
    })
    expect(warn).toHaveBeenCalledTimes(2)

    // Different path warns via async readHtml (Nitro 3 path) once even under concurrent calls.
    const readHtml = vi.fn(async () => heavyHtml)
    monitor({ path: '/app/other', status: 200, contentType: 'text/html', readHtml })
    monitor({ path: '/app/other', status: 200, contentType: 'text/html', readHtml })
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(3))
    expect(readHtml).toHaveBeenCalledTimes(1)
  })
})
