export const SOFT_404_PROBE_SEGMENT = '/nuxt-seo-404-probe'
export const PAYLOAD_SIZE_LIMIT_BYTES = 100 * 1024
export const MAX_PAYLOAD_INSPECT_BYTES = 2 * 1024 * 1024

const S_MAXAGE_RE = /^s-maxage\s*=\s*(\d+)$/
const COOKIE_NAME_RE = /^[!#$%&'*+\-.^`|~\w]+$/
const SCRIPT_NUXT_DATA_OPEN_RE = /<script\b[^>]*\sid=(?:"__NUXT_DATA__"|'__NUXT_DATA__')[^>]*>/i
const SCRIPT_CLOSE_RE = /<\/script\b/i
const META_TAG_RE = /<meta\b[^>]*>/gi
const META_NAME_RE = /(?:^|\s)name\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i
const META_CONTENT_RE = /(?:^|\s)content\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i
const META_PRODUCTION_CONTENT_RE = /(?:^|\s)data-production-content\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i
const ROBOTS_SCOPED_RULE_RE = /^([\w-]+)\s*:\s*(\S.*)$/
const ROBOTS_PARAMETER_DIRECTIVE_RE = /^(?:max-snippet|max-image-preview|max-video-preview|unavailable_after)$/i
const WHITESPACE_OR_COMMA_RE = /[\s,]+/

const textEncoder = new TextEncoder()

export interface AnonymousSetCookieInput {
  path: string
  status: number
  contentType: string
  cacheControl?: string
  setCookie?: string | string[]
}

export interface AnonymousSetCookieFinding {
  _tag: 'AnonymousSetCookie'
  path: string
  cookieNames: string[]
  message: string
}

export interface PayloadTooHeavyInput {
  path: string
  status: number
  contentType: string
  html: string
  limitBytes?: number
}

export interface PayloadTooHeavyFinding {
  _tag: 'PayloadTooHeavy'
  path: string
  bytes: number
  limitBytes: number
  message: string
}

export interface Soft404ResponseInput {
  path: string
  status: number
  xRobotsTag?: string | null
  xRobotsProduction?: string | null
  productionPreview?: boolean
  html?: string
}

export interface SiteSoft404Finding {
  _tag: 'SiteSoft404'
  path: string
  status: number
  message: string
}

export interface Soft404ProbeResponse {
  status: number
  headers: Pick<Headers, 'get'>
  text: () => Promise<string>
}

export interface RuntimeHygieneResponse {
  path: string
  status: number
  contentType: string
  cacheControl?: string
  setCookie?: string | string[]
  html?: string
  readPayloadBytes?: () => Promise<number | undefined>
}

function normalizePath(path: string): string {
  const withoutQuery = path.split('?')[0] || '/'
  return withoutQuery.length > 1 ? withoutQuery.replace(/\/$/, '') : withoutQuery
}

function isHtmlSuccessResponse(status: number, contentType: string): boolean {
  return status >= 200 && status < 300 && contentType.toLowerCase().includes('text/html')
}

export function getSoft404ProbePath(baseURL: string): string {
  return `${baseURL.replace(/\/$/, '')}${SOFT_404_PROBE_SEGMENT}`
}

function isPubliclyCacheable(cacheControl: string | undefined): boolean {
  if (!cacheControl)
    return false
  const directives = cacheControl.split(',').map(part => part.trim().toLowerCase()).filter(Boolean)
  if (directives.some(directive => directive === 'private' || directive === 'no-store' || (S_MAXAGE_RE.exec(directive)?.[1] === '0')))
    return false
  return directives.some((directive) => {
    if (directive === 'public')
      return true
    const match = S_MAXAGE_RE.exec(directive)
    return match !== null && Number(match[1]) > 0
  })
}

function extractSetCookieNames(setCookie: string | string[] | undefined): string[] {
  if (!setCookie)
    return []
  // Preserve individual Set-Cookie header boundaries; splitting on commas can misread
  // cookie values or attributes such as `Path=/reports,region=west` as extra cookie names.
  const entries = Array.isArray(setCookie) ? setCookie : [setCookie]
  const names: string[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    const equalsIndex = entry.indexOf('=')
    if (equalsIndex <= 0)
      continue
    const name = entry.slice(0, equalsIndex).trim()
    if (!COOKIE_NAME_RE.test(name) || seen.has(name))
      continue
    seen.add(name)
    names.push(name)
  }
  return names
}

/** Detect publicly cacheable 2xx HTML responses that also send Set-Cookie headers. */
export function checkAnonymousSetCookie(input: AnonymousSetCookieInput): AnonymousSetCookieFinding | undefined {
  if (!isHtmlSuccessResponse(input.status, input.contentType))
    return undefined
  if (!isPubliclyCacheable(input.cacheControl))
    return undefined
  const cookieNames = extractSetCookieNames(input.setCookie)
  if (!cookieNames.length)
    return undefined
  const path = normalizePath(input.path)
  return {
    _tag: 'AnonymousSetCookie',
    path,
    cookieNames,
    message: `Publicly cacheable HTML for "${path}" sends Set-Cookie (${cookieNames.join(', ')}). Remove Set-Cookie or set Cache-Control: private so CDNs can cache it.`,
  }
}

function createPayloadTooHeavyFinding(path: string, bytes: number, limitBytes: number): PayloadTooHeavyFinding | undefined {
  if (bytes <= limitBytes)
    return undefined
  const normalizedPath = normalizePath(path)
  const kb = Math.ceil(bytes / 1024)
  const limitKb = Math.round(limitBytes / 1024)
  return {
    _tag: 'PayloadTooHeavy',
    path: normalizedPath,
    bytes,
    limitBytes,
    message: `__NUXT_DATA__ payload for "${normalizedPath}" is ${kb} KB (limit: ${limitKb} KB). Reduce serialized useAsyncData or useFetch data to keep HTML fast.`,
  }
}

function measureNuxtDataPayloadBytes(html: string): number | undefined {
  const openMatch = SCRIPT_NUXT_DATA_OPEN_RE.exec(html)
  if (!openMatch)
    return undefined
  const contentStart = openMatch.index + openMatch[0].length
  const closeMatch = SCRIPT_CLOSE_RE.exec(html.slice(contentStart))
  if (!closeMatch)
    return undefined
  const content = html.slice(contentStart, contentStart + closeMatch.index)
  return textEncoder.encode(content).byteLength
}

/** Measure __NUXT_DATA__ bytes from a response stream with a strict inspection cap and early cancel. */
export async function measureNuxtDataPayloadFromStream(
  stream: ReadableStream<Uint8Array>,
  options: { limitBytes?: number, maxInspectBytes?: number } = {},
): Promise<number | undefined> {
  const limitBytes = options.limitBytes ?? PAYLOAD_SIZE_LIMIT_BYTES
  const maxInspectBytes = options.maxInspectBytes ?? MAX_PAYLOAD_INSPECT_BYTES
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let totalBytes = 0
  let insidePayload = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done)
        break
      const remaining = maxInspectBytes - totalBytes
      const slice = value.byteLength > remaining ? value.subarray(0, Math.max(0, remaining)) : value
      totalBytes += slice.byteLength
      buffer += decoder.decode(slice, { stream: true })
      if (!insidePayload) {
        const openMatch = SCRIPT_NUXT_DATA_OPEN_RE.exec(buffer)
        if (openMatch) {
          buffer = buffer.slice(openMatch.index + openMatch[0].length)
          insidePayload = true
        }
        else if (totalBytes >= maxInspectBytes) {
          await reader.cancel().catch(() => {
            // Stream cancellation errors on a cloned dev response are ignorable.
          })
          return undefined
        }
        else {
          // Retain only the trailing partial tag so HTML before __NUXT_DATA__ is not buffered.
          const lastTagStart = buffer.lastIndexOf('<')
          buffer = lastTagStart >= 0 ? buffer.slice(lastTagStart) : ''
        }
      }
      if (insidePayload) {
        const closeMatch = SCRIPT_CLOSE_RE.exec(buffer)
        if (closeMatch) {
          await reader.cancel().catch(() => {
            // Stream cancellation errors on a cloned dev response are ignorable.
          })
          return textEncoder.encode(buffer.slice(0, closeMatch.index)).byteLength
        }
        if (totalBytes >= maxInspectBytes) {
          await reader.cancel().catch(() => {
            // Stream cancellation errors on a cloned dev response are ignorable.
          })
          const partialBytes = textEncoder.encode(buffer).byteLength
          return partialBytes > limitBytes ? partialBytes : undefined
        }
      }
    }
    buffer += decoder.decode()
    if (!insidePayload)
      return measureNuxtDataPayloadBytes(buffer)
    const closeMatch = SCRIPT_CLOSE_RE.exec(buffer)
    if (!closeMatch)
      return undefined
    return textEncoder.encode(buffer.slice(0, closeMatch.index)).byteLength
  }
  finally {
    reader.releaseLock()
  }
}

/** Detect 2xx HTML responses whose serialized __NUXT_DATA__ payload exceeds the byte limit. */
export function checkPayloadTooHeavy(input: PayloadTooHeavyInput): PayloadTooHeavyFinding | undefined {
  if (!isHtmlSuccessResponse(input.status, input.contentType))
    return undefined
  const limitBytes = input.limitBytes ?? PAYLOAD_SIZE_LIMIT_BYTES
  const bytes = measureNuxtDataPayloadBytes(input.html)
  if (bytes === undefined)
    return undefined
  return createPayloadTooHeavyFinding(input.path, bytes, limitBytes)
}

function hasNoindexDirective(value: string): boolean {
  return value.toLowerCase().split(WHITESPACE_OR_COMMA_RE).some(token => token === 'noindex' || token === 'none')
}

function hasNoindexRobotsHeader(xRobotsTag: string | null | undefined): boolean {
  if (!xRobotsTag)
    return false
  let crawlerScoped = false
  for (const segment of xRobotsTag.split(',')) {
    const trimmed = segment.trim()
    if (!trimmed)
      continue
    const scopedMatch = ROBOTS_SCOPED_RULE_RE.exec(trimmed)
    if (scopedMatch) {
      const prefix = scopedMatch[1]!
      if (ROBOTS_PARAMETER_DIRECTIVE_RE.test(prefix))
        continue
      crawlerScoped = prefix.toLowerCase() !== 'all'
      if (!crawlerScoped && hasNoindexDirective(scopedMatch[2]!))
        return true
      continue
    }
    if (!crawlerScoped && hasNoindexDirective(trimmed))
      return true
  }
  return false
}

function stripHtmlComments(html: string): string {
  let result = ''
  let cursor = 0
  while (cursor < html.length) {
    const start = html.indexOf('<!--', cursor)
    if (start === -1) {
      result += html.slice(cursor)
      break
    }
    result += html.slice(cursor, start)
    const end = html.indexOf('-->', start + 4)
    if (end === -1)
      break
    cursor = end + 3
  }
  return result
}

function hasNoindexRobotsMeta(html: string): boolean {
  const uncommented = stripHtmlComments(html)
  META_TAG_RE.lastIndex = 0
  let match = META_TAG_RE.exec(uncommented)
  while (match) {
    const tag = match[0]
    const nameMatch = META_NAME_RE.exec(tag)
    const name = (nameMatch?.[1] ?? nameMatch?.[2] ?? nameMatch?.[3] ?? '').trim().toLowerCase()
    if (name === 'robots') {
      // @nuxtjs/robots emits data-production-content in dev so dev-only default noindex does not mask production rules.
      const productionMatch = META_PRODUCTION_CONTENT_RE.exec(tag)
      const contentMatch = productionMatch || META_CONTENT_RE.exec(tag)
      const content = contentMatch?.[1] ?? contentMatch?.[2] ?? contentMatch?.[3] ?? ''
      if (hasNoindexDirective(content))
        return true
    }
    match = META_TAG_RE.exec(uncommented)
  }
  return false
}

/** Detect unknown URL responses that return HTTP 2xx without a production noindex directive. */
export function checkSoft404Response(input: Soft404ResponseInput): SiteSoft404Finding | undefined {
  if (input.status < 200 || input.status >= 300)
    return undefined
  // Under ?mockProductionEnv=true, X-Robots-Tag already bypasses dev defaults while honoring
  // wildcard Disallow: /, route rules, page meta, and useRobotsRule(). Otherwise prefer
  // X-Robots-Production when present so dev-only Site Config defaults do not mask soft 404s.
  const effectiveHeader = !input.productionPreview && input.xRobotsProduction
    ? input.xRobotsProduction
    : input.xRobotsTag
  if (hasNoindexRobotsHeader(effectiveHeader))
    return undefined
  if (input.html && hasNoindexRobotsMeta(input.html))
    return undefined
  return {
    _tag: 'SiteSoft404',
    path: input.path,
    status: input.status,
    message: `Unknown URL "${input.path}" returned HTTP ${input.status} without a noindex directive (soft 404). Return HTTP 404 or add X-Robots-Tag / <meta name="robots" content="noindex"> for missing pages.`,
  }
}

/** Probe a synthetic nonexistent path once to detect site-wide soft 404 responses. */
export async function probeSiteSoft404(options: {
  baseURL: string
  fetch: (path: string, signal: AbortSignal) => Promise<Soft404ProbeResponse>
  timeout?: number
}): Promise<SiteSoft404Finding | undefined> {
  const path = getSoft404ProbePath(options.baseURL)
  const probeUrl = `${path}?mockProductionEnv=true`
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new Error('Soft 404 probe timed out'))
    }, options.timeout ?? 3000)
  })
  const run = async (): Promise<SiteSoft404Finding | undefined> => {
    const response = await options.fetch(probeUrl, controller.signal)
    if (!response || typeof response.status !== 'number' || response.status < 200 || response.status >= 300)
      return undefined
    const xRobotsTag = response.headers?.get('x-robots-tag')
    const xRobotsProduction = response.headers?.get('x-robots-production')
    if (hasNoindexRobotsHeader(xRobotsTag))
      return undefined
    const html = await response.text()
    return checkSoft404Response({ path, status: response.status, xRobotsTag, xRobotsProduction, productionPreview: true, html })
  }
  return Promise.race([Promise.resolve().then(run), timeout])
    .catch(() => {
      // Probe failures and timeouts are ignorable in dev so the app is never disrupted.
      return undefined
    })
    .finally(() => clearTimeout(timer))
}

/** Observe 2xx HTML responses in dev and emit each hygiene warning at most once per path. */
export function createRuntimeHygieneMonitor(options: {
  baseURL: string
  warn: (message: string) => void
  payloadLimitBytes?: number
}): (response: RuntimeHygieneResponse) => void {
  const probePath = normalizePath(getSoft404ProbePath(options.baseURL))
  const limitBytes = options.payloadLimitBytes ?? PAYLOAD_SIZE_LIMIT_BYTES
  const warnedCookiePaths = new Set<string>()
  const warnedPayloadPaths = new Set<string>()
  const pendingPayloadPaths = new Set<string>()

  return (response) => {
    if (!isHtmlSuccessResponse(response.status, response.contentType))
      return
    const path = normalizePath(response.path)
    if (path === probePath)
      return

    if (!warnedCookiePaths.has(path)) {
      const cookieFinding = checkAnonymousSetCookie(response)
      if (cookieFinding) {
        warnedCookiePaths.add(path)
        options.warn(cookieFinding.message)
      }
    }

    if (!warnedPayloadPaths.has(path)) {
      if (typeof response.html === 'string') {
        const payloadFinding = checkPayloadTooHeavy({
          path: response.path,
          status: response.status,
          contentType: response.contentType,
          html: response.html,
          limitBytes,
        })
        if (payloadFinding) {
          warnedPayloadPaths.add(path)
          options.warn(payloadFinding.message)
        }
      }
      else if (response.readPayloadBytes && !pendingPayloadPaths.has(path)) {
        pendingPayloadPaths.add(path)
        void response.readPayloadBytes()
          .then((bytes) => {
            if (typeof bytes !== 'number' || warnedPayloadPaths.has(path))
              return
            const payloadFinding = createPayloadTooHeavyFinding(response.path, bytes, limitBytes)
            if (payloadFinding) {
              warnedPayloadPaths.add(path)
              options.warn(payloadFinding.message)
            }
          })
          .catch(() => {
            // Body read failures on cloned dev responses are ignorable so page responses stay unaffected.
          })
          .finally(() => {
            pendingPayloadPaths.delete(path)
          })
      }
    }
  }
}
