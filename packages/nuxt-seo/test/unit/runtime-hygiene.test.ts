import { describe, expect, it, vi } from 'vitest'
import {
  checkAnonymousSetCookie,
  checkPayloadTooHeavy,
  checkSoft404Response,
  createRuntimeHygieneMonitor,
  createSoft404ProbePath,
  measureNuxtDataPayloadFromStream,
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

  it('preserves individual Set-Cookie header boundaries and never logs cookie attributes containing commas', () => {
    const single = checkAnonymousSetCookie({
      path: '/',
      status: 200,
      contentType: 'text/html',
      cacheControl: 's-maxage=600, stale-while-revalidate=60',
      setCookie: 'session=opaque; Path=/reports,region=west; Expires=Wed, 21 Oct 2026 07:28:00 GMT',
    })
    expect(single?.cookieNames).toEqual(['session'])
    expect(single?.message).not.toContain('region')

    const array = checkAnonymousSetCookie({
      path: '/',
      status: 200,
      contentType: 'text/html',
      cacheControl: 'public, max-age=60',
      setCookie: [
        'session=opaque; Path=/reports,region=west',
        'prefs=a,b=c; Path=/',
      ],
    })
    expect(array?.cookieNames).toEqual(['session', 'prefs'])
    expect(array?.message).not.toContain('region')
    expect(array?.message).not.toContain('b=c')
  })

  it.each([
    ['private cache-control', { status: 200, contentType: 'text/html', cacheControl: 'private, max-age=60', setCookie: 'a=1' }],
    ['no-store with public', { status: 200, contentType: 'text/html', cacheControl: 'public, no-store', setCookie: 'a=1' }],
    ['zero s-maxage', { status: 200, contentType: 'text/html', cacheControl: 's-maxage=0', setCookie: 'a=1' }],
    ['public with zero s-maxage leading zeroes', { status: 200, contentType: 'text/html', cacheControl: 'public, s-maxage=00', setCookie: 'a=1' }],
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

  it('measures chunked streams accurately and cancels once the payload closes or inspection cap is reached', async () => {
    const encoder = new TextEncoder()
    let canceled = false
    let emitted = 0
    const chunks = [
      '<html><body><script type="application/json" id="__NUXT_',
      'DATA__">{"hello":"world"}</scr',
      'ipt><div>trailing',
      'never-read-chunk</div></body></html>',
    ]
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (emitted < chunks.length) {
          controller.enqueue(encoder.encode(chunks[emitted++]!))
        }
        else {
          controller.close()
        }
      },
      cancel() {
        canceled = true
      },
    })
    const bytes = await measureNuxtDataPayloadFromStream(stream)
    expect(bytes).toBe(encoder.encode('{"hello":"world"}').byteLength)
    expect(canceled).toBe(true)
    expect(emitted).toBe(3)

    let cappedCancel = false
    let pulled = 0
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++
        controller.enqueue(new Uint8Array(64).fill(97))
      },
      cancel() {
        cappedCancel = true
      },
    })
    const cappedResult = await measureNuxtDataPayloadFromStream(endless, { limitBytes: 100, maxInspectBytes: 128 })
    expect(cappedResult).toBeUndefined()
    expect(cappedCancel).toBe(true)
    expect(pulled).toBeLessThanOrEqual(3)

    // A single oversized chunk is sliced to maxInspectBytes before decoding.
    const singleOversized = new ReadableStream<Uint8Array>({
      start(controller) {
        const prefix = 'a'.repeat(200)
        const hiddenPayload = `<script id="__NUXT_DATA__">${'b'.repeat(200)}</script>`
        controller.enqueue(encoder.encode(prefix + hiddenPayload))
        controller.close()
      },
    })
    expect(await measureNuxtDataPayloadFromStream(singleOversized, { limitBytes: 100, maxInspectBytes: 128 })).toBeUndefined()
  })
})

describe('site soft-404 check', () => {
  it('warns when a nonexistent path returns 2xx without noindex', () => {
    const finding = checkSoft404Response({
      path: '/nuxt-seo-404-probe',
      status: 200,
      xRobotsTag: 'index, follow',
      html: '<html><head><meta name="robots" content="index, follow"></head><body>Not found</body></html>',
    })
    expect(finding?._tag).toBe('SiteSoft404')
    expect(finding?.status).toBe(200)
    expect(finding?.message).toContain('HTTP 200')
    expect(finding?.message).toContain('noindex')
  })

  it('does not let dev-only default Robots noindex mask a production-indexable soft 404', () => {
    const finding = checkSoft404Response({
      path: '/nuxt-seo-404-probe',
      status: 200,
      xRobotsTag: 'noindex, nofollow',
      xRobotsProduction: 'index, follow, max-image-preview:large',
      html: '<html><head><meta name="robots" content="noindex, nofollow" data-hint="Site Config" data-production-content="index, follow, max-image-preview:large"></head><body>Catch-all</body></html>',
    })
    expect(finding?._tag).toBe('SiteSoft404')

    // Explicit production noindex in X-Robots-Production or page-level meta still suppresses the warning.
    expect(checkSoft404Response({
      path: '/nuxt-seo-404-probe',
      status: 200,
      xRobotsTag: 'noindex, nofollow',
      xRobotsProduction: 'noindex, nofollow',
      html: '<html><head><meta name="robots" content="noindex, nofollow" data-production-content="noindex, nofollow"></head></html>',
    })).toBeUndefined()

    // Page-level noindex via useRobotsRule() emits an active <meta name="robots" content="noindex"> without data-production-content.
    expect(checkSoft404Response({
      path: '/nuxt-seo-404-probe-test',
      status: 200,
      xRobotsTag: 'noindex',
      xRobotsProduction: 'index, follow',
      html: '<html><head><meta name="robots" content="index, follow" data-production-content="index, follow"><meta name="robots" content="noindex" data-hint="useRobotsRule,./pages/[...slug].vue"></head></html>',
    })).toBeUndefined()
  })

  it('does not confuse noimageindex, crawler-scoped noindex, commented/CDATA meta tags, or non-robots meta tags with global noindex', () => {
    expect(checkSoft404Response({
      path: '/nuxt-seo-404-probe-test',
      status: 200,
      xRobotsTag: 'noimageindex',
      html: '<html><head><meta name="description" content="noindex"></head></html>',
    })?._tag).toBe('SiteSoft404')

    expect(checkSoft404Response({
      path: '/nuxt-seo-404-probe-test',
      status: 200,
      xRobotsTag: 'googlebot-news: noindex',
      html: '<html><head><!-- <meta name="robots" content="noindex"> --><![CDATA[<meta name="robots" content="noindex">]]></head><body>Catch-all</body></html>',
    })?._tag).toBe('SiteSoft404')

    expect(checkSoft404Response({
      path: '/nuxt-seo-404-probe-test',
      status: 200,
      xRobotsTag: 'all: noindex',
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
    expect(checkSoft404Response({ path: '/nuxt-seo-404-probe-test', ...input })).toBeUndefined()
  })

  it('probes a unique path respecting baseURL with ?mockProductionEnv=true, respects X-Robots-Production over dev X-Robots-Tag, skips body reads on 404, and fails silently on errors or timeouts', async () => {
    expect(createSoft404ProbePath('/app/', 'abc123')).toBe('/app/nuxt-seo-404-probe-abc123')
    expect(createSoft404ProbePath('/', 'abc123')).toBe('/nuxt-seo-404-probe-abc123')
    expect(createSoft404ProbePath('/')).not.toBe(createSoft404ProbePath('/'))

    const readBody404 = vi.fn(async () => '<html></html>')
    const fetch404 = vi.fn(async () => ({ status: 404, headers: new Headers(), text: readBody404 }))
    expect(await probeSiteSoft404({ baseURL: '/app/', probePath: '/app/nuxt-seo-404-probe-abc123', fetch: fetch404 })).toBeUndefined()
    expect(fetch404).toHaveBeenCalledWith('/app/nuxt-seo-404-probe-abc123?mockProductionEnv=true', expect.any(AbortSignal))
    expect(readBody404).not.toHaveBeenCalled()

    // Even if dev X-Robots-Tag is noindex, indexable X-Robots-Production still triggers soft 404 warning.
    const soft404 = await probeSiteSoft404({
      baseURL: '/app/',
      probePath: '/app/nuxt-seo-404-probe-abc123',
      fetch: async () => ({
        status: 200,
        headers: new Headers({ 'x-robots-tag': 'noindex, nofollow', 'x-robots-production': 'index, follow' }),
        text: async () => '<html><head><meta name="robots" content="noindex, nofollow" data-production-content="index, follow"></head><body>Catch-all</body></html>',
      }),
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
    const probePath = createSoft404ProbePath('/app/', 'abc123')
    const monitor = createRuntimeHygieneMonitor({ ignorePaths: [probePath], warn, payloadLimitBytes: 10 })
    const heavyHtml = `<script id="__NUXT_DATA__">${'x'.repeat(20)}</script>`

    // Probe path is ignored.
    monitor({
      path: probePath,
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

    // Different path warns via async readPayloadBytes (Nitro 3 path) once even under concurrent calls.
    const readPayloadBytes = vi.fn(async () => 20)
    monitor({ path: '/app/other', status: 200, contentType: 'text/html', readPayloadBytes })
    monitor({ path: '/app/other', status: 200, contentType: 'text/html', readPayloadBytes })
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(3))
    expect(readPayloadBytes).toHaveBeenCalledTimes(1)
  })
})
