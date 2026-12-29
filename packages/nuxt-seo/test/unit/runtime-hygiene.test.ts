import { describe, expect, it, vi } from 'vitest'
import {
  checkAnonymousSetCookie,
  checkPayloadTooHeavy,
  createRuntimeHygieneMonitor,
  measureNuxtDataPayloadFromStream,
  PAYLOAD_SIZE_LIMIT_BYTES,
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
    ['RFC 9111 qualified private="Set-Cookie"', { status: 200, contentType: 'text/html', cacheControl: 'public, private="Set-Cookie", max-age=3600', setCookie: 'a=1' }],
    ['RFC 9111 qualified private with multiple fields', { status: 200, contentType: 'text/html', cacheControl: 'public, private="Set-Cookie, Authorization", max-age=3600', setCookie: 'a=1' }],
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
  it('enforces the 256 KB byte boundary and measures UTF-8 bytes accurately', () => {
    expect(PAYLOAD_SIZE_LIMIT_BYTES).toBe(256 * 1024)

    const atLimit = `<script type="application/json" data-nuxt-data="nuxt-app" id="__NUXT_DATA__">${'a'.repeat(PAYLOAD_SIZE_LIMIT_BYTES)}</script>`
    expect(checkPayloadTooHeavy({ path: '/', status: 200, contentType: 'text/html', html: atLimit })).toBeUndefined()

    const overLimit = `<script id='__NUXT_DATA__' type="application/json">${'a'.repeat(PAYLOAD_SIZE_LIMIT_BYTES + 1)}</script>`
    const finding = checkPayloadTooHeavy({ path: '/products?sort=asc', status: 200, contentType: 'text/html; charset=utf-8', html: overLimit })
    expect(finding?._tag).toBe('PayloadTooHeavy')
    expect(finding?.path).toBe('/products')
    expect(finding?.bytes).toBe(PAYLOAD_SIZE_LIMIT_BYTES + 1)
    expect(finding?.message).toContain('257 KB')

    // Multi-byte UTF-8 characters (3 bytes each): 90,000 chars = 270,000 bytes > 262,144 bytes.
    const utf8Heavy = `<script id="__NUXT_DATA__">${'あ'.repeat(90_000)}</script>`
    const utf8Finding = checkPayloadTooHeavy({ path: '/jp', status: 200, contentType: 'text/html', html: utf8Heavy })
    expect(utf8Finding?.bytes).toBe(270_000)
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

describe('runtime hygiene monitor', () => {
  it('warns once per normalized path per check and caches checked passing paths up to the bounded limit', async () => {
    const warn = vi.fn()
    const monitor = createRuntimeHygieneMonitor({ warn, payloadLimitBytes: 10 })
    const heavyHtml = `<script id="__NUXT_DATA__">${'x'.repeat(20)}</script>`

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

    // Passing async payload check caches the path so repeated requests do not re-read/clone.
    const readPassing = vi.fn(async () => 4)
    monitor({ path: '/app/clean', status: 200, contentType: 'text/html', readPayloadBytes: readPassing })
    await new Promise(resolve => setTimeout(resolve, 0))
    monitor({ path: '/app/clean?v=2', status: 200, contentType: 'text/html', readPayloadBytes: readPassing })
    expect(readPassing).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledTimes(2)

    // Heavy async payload check warns once even under concurrent calls.
    const readHeavy = vi.fn(async () => 20)
    monitor({ path: '/app/other', status: 200, contentType: 'text/html', readPayloadBytes: readHeavy })
    monitor({ path: '/app/other', status: 200, contentType: 'text/html', readPayloadBytes: readHeavy })
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(3))
    expect(readHeavy).toHaveBeenCalledTimes(1)
  })

  it('bounds the checked-path cache to 200 entries', async () => {
    const warn = vi.fn()
    const monitor = createRuntimeHygieneMonitor({ warn, payloadLimitBytes: 10 })
    const readFirst = vi.fn(async () => 4)

    monitor({ path: '/page-0', status: 200, contentType: 'text/html', readPayloadBytes: readFirst })
    await new Promise(resolve => setTimeout(resolve, 0))

    // Still cached before eviction.
    monitor({ path: '/page-0', status: 200, contentType: 'text/html', readPayloadBytes: readFirst })
    expect(readFirst).toHaveBeenCalledTimes(1)

    // Fill 200 additional distinct paths to evict /page-0 from the bounded checked set.
    for (let i = 1; i <= 200; i++)
      monitor({ path: `/page-${i}`, status: 200, contentType: 'text/html', html: '<script id="__NUXT_DATA__">ok</script>' })

    // /page-0 was evicted so it can be checked again.
    monitor({ path: '/page-0', status: 200, contentType: 'text/html', readPayloadBytes: readFirst })
    await vi.waitFor(() => expect(readFirst).toHaveBeenCalledTimes(2))
  })
})
