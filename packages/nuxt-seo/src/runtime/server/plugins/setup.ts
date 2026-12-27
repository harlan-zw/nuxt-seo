import type { NuxtSEOModule } from 'nuxtseo-shared/const'
import type { HomepageResponse } from '../utils/setup'
import { evaluateSetupChecklist } from 'nuxtseo-shared/checklist'
import { createModuleLogger } from 'nuxtseo-shared/utils'
import setup from '#nuxt-seo/setup.mjs'
import { getRequestURL, getResponseHeader } from '#nuxtseo/h3'
import { defineNitroPlugin, fetchRawWithEvent, fetchWithEvent } from '#nuxtseo/nitro'
import { getSiteConfig } from '#site-config/server'
import {
  createRuntimeHygieneMonitor,
  createSoft404ProbePath,
  measureNuxtDataPayloadFromStream,
  PAYLOAD_SIZE_LIMIT_BYTES,
  probeSiteSoft404,
} from '../utils/runtime-hygiene'
import { collectSetupDebugData, createHomepageSetupCheck, reportSetupChecklist } from '../utils/setup'
import { claimSetupReport } from '../utils/setup-report'

type SetupEvent = Parameters<typeof fetchWithEvent>[0]
interface Nitro3ResponseHooks {
  hook: (name: 'response', callback: (response: Response, event: SetupEvent) => void) => void
}

function readRecordHeader(headers: Record<string, unknown>, name: string): unknown {
  if (name in headers)
    return headers[name]
  const match = Object.keys(headers).find(key => key.toLowerCase() === name)
  return match ? headers[match] : undefined
}

function readEventResponseHeader(event: SetupEvent, name: string): string | string[] | number | undefined {
  try {
    return getResponseHeader(event, name)
  }
  catch {
    // Unit fixtures and partial mock events may omit Node response bindings.
    return undefined
  }
}

function readHeadersSetCookie(headers: Headers): string | string[] | undefined {
  if (typeof headers.getSetCookie === 'function') {
    const cookies = headers.getSetCookie()
    return cookies.length ? cookies : undefined
  }
  return headers.get('set-cookie') || undefined
}

function toStringHeader(value: unknown): string | undefined {
  if (typeof value === 'string')
    return value
  if (Array.isArray(value))
    return value.filter((item): item is string => typeof item === 'string').join(', ') || undefined
  return undefined
}

function toSetCookieList(value: unknown): string[] {
  if (typeof value === 'string')
    return value ? [value] : []
  if (Array.isArray(value))
    return value.filter((item): item is string => typeof item === 'string' && item.length > 0)
  return []
}

function readNitro2CacheControl(headers: Headers | Record<string, unknown> | undefined, event: SetupEvent): string | undefined {
  const fromHeaders = headers
    ? headers instanceof Headers ? headers.get('cache-control') : toStringHeader(readRecordHeader(headers, 'cache-control'))
    : undefined
  return fromHeaders || toStringHeader(readEventResponseHeader(event, 'cache-control'))
}

function readNitro2SetCookie(headers: Headers | Record<string, unknown> | undefined, event: SetupEvent): string | string[] | undefined {
  const fromHeaders = headers
    ? headers instanceof Headers ? readHeadersSetCookie(headers) : readRecordHeader(headers, 'set-cookie')
    : undefined
  const combined = [
    ...toSetCookieList(fromHeaders),
    ...toSetCookieList(readEventResponseHeader(event, 'set-cookie')),
  ]
  return combined.length ? combined : undefined
}

function isWithinPayloadLimit(headers: Headers): boolean {
  const raw = headers.get('content-length')
  if (!raw)
    return false
  const length = Number(raw)
  return Number.isFinite(length) && length >= 0 && length <= PAYLOAD_SIZE_LIMIT_BYTES
}

export default defineNitroPlugin((nitroApp) => {
  const logger = createModuleLogger('Nuxt SEO')
  const soft404ProbePath = createSoft404ProbePath(setup.baseURL)
  const monitor = createRuntimeHygieneMonitor({
    ignorePaths: [soft404ProbePath],
    warn: message => logger.warn(message),
  })
  const check = createHomepageSetupCheck(setup.baseURL, async ({ event }: HomepageResponse & { event: SetupEvent }) => {
    const installedModuleSlugs = new Set<NuxtSEOModule['slug']>(setup.installedModuleSlugs)
    const disabledModuleSlugs = new Set<NuxtSEOModule['slug']>(setup.disabledModuleSlugs)
    const siteConfig = { ...getSiteConfig(event, { debug: true }) }
    // Site Config v5 defaults indexable to env === 'production' (false in dev) with no _context.indexable.
    // Only skip the probe when indexable: false was explicitly configured, not from the dev default.
    const indexableSource = (siteConfig as { _context?: { indexable?: unknown } })._context?.indexable
    const explicitlyNonIndexable = (siteConfig.indexable === false || String(siteConfig.indexable) === 'false')
      && typeof indexableSource === 'string'
      && indexableSource.length > 0
    const skipSoft404Probe = setup.context?.ssr === false || explicitlyNonIndexable
    const [debugData, soft404] = await Promise.all([
      collectSetupDebugData({
        installedModuleSlugs,
        disabledModuleSlugs,
        baseURL: setup.baseURL,
        fetch: (path, signal) => fetchWithEvent(event, path, { signal }),
      }),
      skipSoft404Probe
        ? undefined
        : probeSiteSoft404({
            baseURL: setup.baseURL,
            probePath: soft404ProbePath,
            fetch: (path, signal) => fetchRawWithEvent(event, path, { signal, redirect: 'manual' }),
          }),
    ])
    // Homepage route rules and request-time updates can differ from debug routes.
    debugData.set('site-config', { ...debugData.get('site-config'), config: siteConfig })
    if (debugData.has('sitemap'))
      debugData.get('sitemap')!.siteConfig = siteConfig
    const results = evaluateSetupChecklist({ installedModuleSlugs, disabledModuleSlugs, debugData, context: setup.context })
    await reportSetupChecklist(results, {
      allowSiteUrlReminder: async () => (await claimSetupReport({ report: 'production-site-url', stateDirectory: setup.stateDirectory }))._tag === 'Allowed',
      allowTips: async () => (await claimSetupReport({ report: 'setup-tips', stateDirectory: setup.stateDirectory }))._tag === 'Allowed',
      warn: message => logger.warn(message),
      info: message => logger.info(message),
    })
    if (soft404)
      logger.warn(soft404.message)
  }, (cause) => {
    logger.warn('Setup checks could not complete:', cause)
  }, setup.homepagePaths)
  if (setup.nitroBuilder === 'nitro-v3') {
    // Nitro 3's native response hook observes the final status and request context.
    // The source checkout uses Nitro 2 types, so narrow only this public hook boundary.
    const hooks = nitroApp.hooks as unknown as Nitro3ResponseHooks
    hooks.hook('response', (response, event) => {
      const path = getRequestURL(event).pathname
      const status = response.status
      const contentType = response.headers.get('content-type') || ''
      check({ event, path, status, contentType })
      if (status >= 200 && status < 300 && contentType.toLowerCase().includes('text/html')) {
        monitor({
          path,
          status,
          contentType,
          cacheControl: response.headers.get('cache-control') || undefined,
          setCookie: readHeadersSetCookie(response.headers),
          readPayloadBytes: isWithinPayloadLimit(response.headers)
            ? undefined
            : () => {
                if (response.bodyUsed || !response.body || response.body.locked)
                  return Promise.resolve(undefined)
                try {
                  const clone = response.clone()
                  return clone.body ? measureNuxtDataPayloadFromStream(clone.body) : Promise.resolve(undefined)
                }
                catch {
                  // A locked or uncloneable response stream cannot be inspected without disrupting the response.
                  return Promise.resolve(undefined)
                }
              },
        })
      }
    })
  }
  else {
    nitroApp.hooks.hook('render:response', (response, { event }) => {
      const headers = response.headers
      const path = getRequestURL(event).pathname
      const status = response.statusCode || 200
      const rawContentType = headers
        ? headers instanceof Headers ? headers.get('content-type') : readRecordHeader(headers, 'content-type')
        : readEventResponseHeader(event, 'content-type')
      const contentType = typeof rawContentType === 'string' ? rawContentType : ''
      check({ event, path, status, contentType })
      if (status >= 200 && status < 300 && contentType.toLowerCase().includes('text/html')) {
        monitor({
          path,
          status,
          contentType,
          cacheControl: readNitro2CacheControl(headers, event),
          setCookie: readNitro2SetCookie(headers, event),
          html: typeof response.body === 'string' ? response.body : undefined,
        })
      }
    })
  }
})
