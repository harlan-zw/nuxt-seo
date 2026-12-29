export const PAYLOAD_SIZE_LIMIT_BYTES = 256 * 1024
export const MAX_PAYLOAD_INSPECT_BYTES = 2 * 1024 * 1024
export const MAX_CHECKED_PATHS = 200

const PRIVATE_DIRECTIVE_RE = /^private(?:=|$)/
const S_MAXAGE_RE = /^s-maxage\s*=\s*(\d+)$/
const COOKIE_NAME_RE = /^[!#$%&'*+\-.^`|~\w]+$/
const SCRIPT_NUXT_DATA_OPEN_RE = /<script\b[^>]*\sid=(?:"__NUXT_DATA__"|'__NUXT_DATA__')[^>]*>/i
const SCRIPT_CLOSE_RE = /<\/script\b/i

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

function isPubliclyCacheable(cacheControl: string | undefined): boolean {
  if (!cacheControl)
    return false
  const directives = cacheControl.split(',').map(part => part.trim().toLowerCase()).filter(Boolean)
  for (const directive of directives) {
    if (PRIVATE_DIRECTIVE_RE.test(directive) || directive === 'no-store')
      return false
    const sMaxAge = S_MAXAGE_RE.exec(directive)
    if (sMaxAge && Number(sMaxAge[1]) === 0)
      return false
  }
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
    message: `Publicly cacheable HTML for "${path}" sends Set-Cookie (${cookieNames.join(', ')}). Remove Set-Cookie to allow CDN caching, or set Cache-Control: private if the response is user-specific.`,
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

function recordBounded(set: Set<string>, value: string, maxSize: number): void {
  if (set.has(value))
    return
  if (set.size >= maxSize) {
    const oldest = set.values().next().value
    if (oldest !== undefined)
      set.delete(oldest)
  }
  set.add(value)
}

/** Observe 2xx HTML responses in dev and emit each hygiene warning at most once per path. */
export function createRuntimeHygieneMonitor(options: {
  warn: (message: string) => void
  payloadLimitBytes?: number
  maxCheckedPaths?: number
}): (response: RuntimeHygieneResponse) => void {
  const limitBytes = options.payloadLimitBytes ?? PAYLOAD_SIZE_LIMIT_BYTES
  const maxCheckedPaths = options.maxCheckedPaths ?? MAX_CHECKED_PATHS
  const warnedCookiePaths = new Set<string>()
  const checkedPayloadPaths = new Set<string>()
  const warnedPayloadPaths = new Set<string>()
  const pendingPayloadPaths = new Set<string>()

  return (response) => {
    if (!isHtmlSuccessResponse(response.status, response.contentType))
      return
    const path = normalizePath(response.path)

    if (!warnedCookiePaths.has(path)) {
      const cookieFinding = checkAnonymousSetCookie(response)
      if (cookieFinding) {
        recordBounded(warnedCookiePaths, path, maxCheckedPaths)
        options.warn(cookieFinding.message)
      }
    }

    if (!checkedPayloadPaths.has(path) && !warnedPayloadPaths.has(path)) {
      if (typeof response.html === 'string') {
        recordBounded(checkedPayloadPaths, path, maxCheckedPaths)
        const payloadFinding = checkPayloadTooHeavy({
          path: response.path,
          status: response.status,
          contentType: response.contentType,
          html: response.html,
          limitBytes,
        })
        if (payloadFinding) {
          recordBounded(warnedPayloadPaths, path, maxCheckedPaths)
          options.warn(payloadFinding.message)
        }
      }
      else if (response.readPayloadBytes && !pendingPayloadPaths.has(path)) {
        pendingPayloadPaths.add(path)
        void response.readPayloadBytes()
          .then((bytes) => {
            recordBounded(checkedPayloadPaths, path, maxCheckedPaths)
            if (typeof bytes !== 'number' || warnedPayloadPaths.has(path))
              return
            const payloadFinding = createPayloadTooHeavyFinding(response.path, bytes, limitBytes)
            if (payloadFinding) {
              recordBounded(warnedPayloadPaths, path, maxCheckedPaths)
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
