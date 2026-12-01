import type { ChecklistItemDefinition, NuxtSEOModule } from './const'
import { evaluateSetupTips } from './setup-tips.ts'

export { getSetupTipOptOuts, parseSetupChecklistContext } from './setup-tips.ts'

export interface ChecklistDetectResult {
  passed: boolean
  detail?: string
}

interface ChecklistItemWithDetect extends ChecklistItemDefinition {
  detect: (data: Record<string, any>, ctx: DetectContext) => ChecklistDetectResult
}

interface DetectContext {
  installedModuleSlugs: Set<string>
  debugData: Map<string, Record<string, any>>
}

export type ChecklistItemStatus = 'passed' | 'failed' | 'unavailable' | 'not-applicable'
export type ModuleChecklistStatus = 'configured' | 'needs-setup' | 'disabled' | 'unavailable' | 'automatic'

export interface ChecklistItemResult extends ChecklistItemDefinition {
  status: ChecklistItemStatus
  action?: string
  passed: boolean
  detail?: string
}

export interface ModuleChecklistResult {
  status: ModuleChecklistStatus
  moduleSlug: NuxtSEOModule['slug']
  moduleLabel: string
  moduleIcon: string
  items: ChecklistItemResult[]
  requiredPending: number
  recommendedPending: number
  totalPending: number
}

export interface ChecklistSummary {
  total: number
  passed: number
  requiredPending: number
  recommendedPending: number
  unavailable: number
}

// Debug endpoint paths for each module
export const DEBUG_ENDPOINTS: Partial<Record<NuxtSEOModule['slug'], string>> = {
  'site-config': '/__site-config__/debug.json',
  'robots': '/__robots__/debug.json',
  'sitemap': '/__sitemap__/debug.json',
  'og-image': '/_og/debug.json',
}

// Module slug used internally by devtools → catalog slug mapping.
// `satisfies` checks the literal keys; the annotation keeps the export indexable by runtime devtools module names.
export const DEVTOOLS_NAME_TO_SLUG: Record<string, NuxtSEOModule['slug']> = {
  'nuxt-robots': 'robots',
  'sitemap': 'sitemap',
  'nuxt-og-image': 'og-image',
  'nuxt-schema-org': 'schema-org',
  'nuxt-seo-utils': 'seo-utils',
  'nuxt-link-checker': 'link-checker',
  'nuxt-site-config': 'site-config',
  'nuxt-ai-ready': 'ai-ready',
  'nuxt-skew-protection': 'skew-protection',
} satisfies Record<string, NuxtSEOModule['slug']>

const MODULE_META: Record<string, { label: string, icon: string }> = {
  'site-config': { label: 'Site Config', icon: 'carbon:settings-check' },
  'robots': { label: 'Robots', icon: 'carbon:bot' },
  'sitemap': { label: 'Sitemap', icon: 'carbon:load-balancer-application' },
  'og-image': { label: 'OG Image', icon: 'carbon:image-search' },
  'seo-utils': { label: 'SEO Utils', icon: 'carbon:tools' },
  'schema-org': { label: 'Schema.org', icon: 'carbon:chart-relationship' },
}

function hasConfiguredSiteUrl(config: Record<string, any> | undefined, stack: unknown): boolean {
  if (typeof config?._context?.url === 'string')
    return config._context.url !== 'nitro:init'
  // Site Config can retain priority -4 when a build environment value overrides it.
  if (config?._priority?.url === -4) {
    return Array.isArray(stack) && stack.some(entry => entry && typeof entry.url === 'string' && entry.url.trim() && (entry._priority ?? 0) > -4)
  }
  return true
}

function detectProductionSiteUrl(config: Record<string, any> | undefined, stack: unknown): ChecklistDetectResult {
  const value = config?.url
  if (!value || !hasConfiguredSiteUrl(config, stack))
    return { passed: false, detail: 'None configured.' }

  const url = typeof value === 'string' && URL.canParse(value) ? new URL(value) : undefined
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:'))
    return { passed: false, detail: 'Use an absolute HTTP or HTTPS URL.' }

  const host = url.hostname.replace(/\.$/, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host === '[::]' || host === '0.0.0.0' || /^127\.\d+\.\d+\.\d+$/.test(host))
    return { passed: false, detail: 'Local URLs such as localhost work during development.' }

  return { passed: true, detail: value }
}

export function isProductionSiteUrlCheck(item: Pick<ChecklistItemDefinition, 'id'>): boolean {
  return item.id === 'site-url' || item.id === 'site-url-set'
}

const productionSiteUrlAction = 'Before deploying, set site.url in nuxt.config.ts or set NUXT_SITE_URL in your deployment environment.'
const productionSiteUrlDocs = 'https://nuxtseo.com/docs/site-config/guides/setting-site-config'

// Checklist definitions with detection logic per module
const CHECKLIST_DEFINITIONS: Partial<Record<NuxtSEOModule['slug'], ChecklistItemWithDetect[]>> = {
  'site-config': [
    {
      id: 'site-url',
      label: 'Production site URL',
      description: 'Use your live site URL for canonical URLs, sitemaps, and OG images.',
      level: 'required',
      docsUrl: productionSiteUrlDocs,
      detect: data => detectProductionSiteUrl(data.config, data.stack),
    },
    {
      id: 'site-name',
      label: 'Site name set',
      description: 'Used for default meta tags, Schema.org, and OG tags across all modules.',
      level: 'required',
      docsUrl: 'https://nuxtseo.com/docs/site-config/getting-started/how-it-works',
      detect: (data) => {
        const name = data?.config?.name || ''
        const passed = !!name && name !== 'My Site'
        return { passed, detail: passed ? name : 'Not configured' }
      },
    },
  ],
  'robots': [
    {
      id: 'no-validation-errors',
      label: 'No robots.txt validation errors',
      description: 'Your robots.txt should be free of syntax errors that could confuse crawlers.',
      level: 'required',
      docsUrl: 'https://nuxtseo.com/docs/robots/getting-started/installation',
      detect: (data) => {
        const errors = data?.validation?.errors || []
        const passed = errors.length === 0
        return { passed, detail: passed ? 'No errors' : `${errors.length} ${errors.length === 1 ? 'error' : 'errors'} found` }
      },
    },
  ],
  'sitemap': [
    {
      id: 'site-url-set',
      label: 'Production site URL for sitemaps',
      description: 'Use your live site URL for sitemap entries.',
      level: 'required',
      docsUrl: productionSiteUrlDocs,
      detect: (data, ctx) => detectProductionSiteUrl(data.siteConfig, ctx.debugData.get('site-config')?.stack),
    },
    {
      id: 'no-source-errors',
      label: 'No sitemap source errors',
      description: 'All configured sitemap sources should resolve successfully.',
      level: 'required',
      docsUrl: 'https://nuxtseo.com/docs/sitemap/guides/dynamic-urls',
      detect: (data) => {
        const sources = data?.globalSources || []
        const sitemaps = data?.sitemaps || {}
        const allSources = [
          ...sources,
          ...Object.values(sitemaps).flatMap((s: any) => s.sources || []),
        ]
        const failures = allSources.filter((s: any) => s._isFailure || s.error)
        const passed = failures.length === 0
        return { passed, detail: passed ? 'All sources OK' : `${failures.length} ${failures.length === 1 ? 'source' : 'sources'} failing` }
      },
    },
  ],
  'og-image': [
    {
      id: 'renderer',
      label: 'Renderer installed',
      description: 'A renderer (Takumi, Satori, or Browser) is required to generate OG images.',
      level: 'required',
      docsUrl: 'https://nuxtseo.com/docs/og-image/getting-started/installation',
      detect: (data) => {
        const compat = data?.compatibility || {}
        const hasTakumi = compat.takumi && compat.takumi !== false
        const hasSatori = compat.satori && compat.satori !== false
        const hasBrowser = compat.browser && compat.browser !== false
        const passed = hasTakumi || hasSatori || hasBrowser
        const renderers = [hasTakumi && 'takumi', hasSatori && 'satori', hasBrowser && 'browser'].filter(Boolean)
        return { passed, detail: passed ? `Available: ${renderers.join(', ')}` : 'No renderer installed' }
      },
    },
  ],
}

export interface SetupChecklistContext {
  tipsEnabled?: boolean
  ssr: boolean
  hasI18n: boolean
  hasDynamicRoutes: boolean
  hasContent: boolean
  isPrerendered?: boolean
  hasPrerenderedRoutes?: boolean
  devtoolsEnabled?: boolean
  nuxtMajor?: number
  nitroPreset?: string
  sitemapPrerendered?: boolean
  hasSitemapOutputHook?: boolean
  /**
   * Production secret status for OG Image signing. Unset when runtime URLs are unsigned.
   */
  ogImageSecret?: 'configured' | 'missing'
  /** Production secret status for AI Ready Runtime Sync. Unset when Runtime Sync is disabled. */
  aiReadySecret?: 'configured' | 'missing'
  optOuts?: Partial<Record<NuxtSEOModule['slug'], string[]>>
  moduleOptions?: Partial<Record<NuxtSEOModule['slug'], Record<string, unknown>>>
}

export interface SetupChecklistInput {
  installedModuleSlugs: Set<NuxtSEOModule['slug']>
  debugData: Map<NuxtSEOModule['slug'], Record<string, any>>
  disabledModuleSlugs?: Set<NuxtSEOModule['slug']>
  context?: SetupChecklistContext
}

const AUTOMATIC_MODULES: Record<string, { label: string, icon: string }> = {
  'link-checker': { label: 'Link Checker', icon: 'carbon:find' },
  'ai-ready': { label: 'AI Ready', icon: 'carbon:bot' },
  'skew-protection': { label: 'Skew Protection', icon: 'carbon:security' },
}

const SETUP_ACTIONS: Record<string, string> = {
  'site-url': productionSiteUrlAction,
  'site-url-set': productionSiteUrlAction,
  'site-name': 'Set site.name to your site name.',
  'renderer': 'Install your OG Image renderer dependencies, or set ogImage: false.',
  'no-validation-errors': 'Correct the robots.txt errors shown in DevTools.',
  'no-source-errors': 'Correct the failing sitemap sources shown in DevTools.',
  'app-secret': 'Set NUXT_APP_SECRET in production. Generate it with openssl rand -base64 32.',
}

/** Required checks decided from build metadata. Debug endpoints cannot observe these settings. */
function evaluateContextChecks(slug: NuxtSEOModule['slug'], context: SetupChecklistContext | undefined): ChecklistItemResult[] {
  const secret = slug === 'og-image' ? context?.ogImageSecret : slug === 'ai-ready' ? context?.aiReadySecret : undefined
  if (!secret)
    return []
  const passed = secret === 'configured'
  return [{
    id: 'app-secret',
    label: 'Production secret configured',
    description: slug === 'og-image'
      ? 'OG Image needs a production secret to sign image URLs. Without a valid secret, image requests return 500. Pages still render.'
      : 'AI Ready needs a production secret to authenticate protected Runtime Sync requests.',
    level: 'required',
    docsUrl: 'https://nuxt.com/docs/4.x/guide/going-further/runtime-config#application-secret',
    status: passed ? 'passed' : 'failed',
    passed,
    detail: passed ? 'Configured' : 'Local setup has no valid production secret.',
    action: SETUP_ACTIONS['app-secret'],
  }]
}

function hasEvidence(slug: string, item: ChecklistItemWithDetect, data: Record<string, any> | undefined): data is Record<string, any> {
  if (!data)
    return false
  if (slug === 'site-config')
    return !!data.config && typeof data.config === 'object'
  if (slug === 'robots') {
    return !(typeof data.robotsTxt === 'string' && /^\s*(?:<!doctype\s+html|<html\b)/i.test(data.robotsTxt))
      && Array.isArray(data.validation?.errors) && Array.isArray(data.validation?.sitemaps)
  }
  if (slug === 'sitemap') {
    if (item.id === 'site-url-set')
      return !!data.siteConfig && typeof data.siteConfig === 'object'
    return Array.isArray(data.globalSources)
      && data.globalSources.every((source: unknown) => source !== null && typeof source === 'object')
      && !!data.sitemaps && typeof data.sitemaps === 'object'
      && Object.values(data.sitemaps).every((sitemap: any) => sitemap !== null && typeof sitemap === 'object' && (!sitemap.sources || (Array.isArray(sitemap.sources) && sitemap.sources.every((source: unknown) => source !== null && typeof source === 'object'))))
  }
  if (slug === 'og-image')
    return item.id === 'renderer' ? !!data.compatibility && typeof data.compatibility === 'object' : Array.isArray(data.componentNames)
  return true
}

/** Evaluate resolved module evidence without fetching endpoints or mutating application state. */
export function evaluateSetupChecklist(input: SetupChecklistInput): ModuleChecklistResult[] {
  const orderedSlugs: NuxtSEOModule['slug'][] = ['site-config', 'robots', 'sitemap', 'og-image', 'schema-org', 'seo-utils', 'link-checker', 'ai-ready', 'skew-protection']
  const ctx: DetectContext = { installedModuleSlugs: input.installedModuleSlugs, debugData: input.debugData }
  return orderedSlugs.filter(slug => input.installedModuleSlugs.has(slug) || input.disabledModuleSlugs?.has(slug)).map((slug) => {
    const meta = MODULE_META[slug] || AUTOMATIC_MODULES[slug]!
    const data = input.debugData.get(slug)
    const disabled = input.disabledModuleSlugs?.has(slug) === true
    const items: ChecklistItemResult[] = (CHECKLIST_DEFINITIONS[slug] || []).map((def) => {
      const { detect, ...definition } = def
      if (disabled)
        return { ...definition, status: 'not-applicable', passed: false }
      if (!hasEvidence(slug, def, data))
        return { ...definition, status: 'unavailable', passed: false, detail: 'Setup could not be checked.' }
      const result = detect(data, ctx)
      return { ...definition, ...result, status: result.passed ? 'passed' : 'failed', action: SETUP_ACTIONS[def.id] }
    })
    if (!disabled)
      items.push(...evaluateContextChecks(slug, input.context))
    const requiredPending = items.filter(item => item.level === 'required' && item.status === 'failed').length
    const status: ModuleChecklistStatus = disabled ? 'disabled' : requiredPending ? 'needs-setup' : items.some(item => item.status === 'unavailable') ? 'unavailable' : !items.length || items.every(item => item.status === 'not-applicable') ? 'automatic' : 'configured'
    if (status === 'configured' || status === 'automatic')
      items.push(...evaluateSetupTips(slug, input))
    const recommendedPending = items.filter(item => item.level === 'recommended' && item.status === 'failed').length
    return { moduleSlug: slug, moduleLabel: meta.label, moduleIcon: meta.icon, items, requiredPending, recommendedPending, totalPending: requiredPending + recommendedPending, status }
  })
}

/** Terminal output can hide cooldown-limited findings from the DevTools checklist. */
export function formatSetupReport(results: ModuleChecklistResult[], options: { showTips?: boolean, showSiteUrlReminder?: boolean } = {}): string {
  const labels: Record<ModuleChecklistStatus, string> = { 'configured': 'Configured', 'needs-setup': 'Needs setup', 'disabled': 'Disabled', 'unavailable': 'Not checked', 'automatic': 'Automatic' }
  const summary = results.filter(result => options.showSiteUrlReminder !== false || result.status !== 'needs-setup'
    || result.items.some(item => item.status === 'failed' && item.level === 'required' && !isProductionSiteUrlCheck(item)))
  const lines = ['Nuxt SEO setup', ...summary.map(result => `  ${result.moduleLabel}: ${labels[result.status]}`)]
  if (results.some(result => result.status === 'unavailable'))
    lines.push('', 'Some module data was unavailable. Open DevTools to retry setup checks.')
  for (const [level, heading] of [['required', 'Required setup:'], ['recommended', 'Optional tips:']] as const) {
    if (level === 'recommended' && options.showTips === false)
      continue
    const candidates = results.flatMap(result => result.items.filter(item => item.status === 'failed' && item.level === level).map(item => ({ moduleLabel: result.moduleLabel, item })))
    const hasSiteUrlFailure = candidates.some(({ item }) => item.id === 'site-url')
    const eligible = candidates.filter(({ item }) => !isProductionSiteUrlCheck(item)
      || (options.showSiteUrlReminder !== false && (item.id === 'site-url' || !hasSiteUrlFailure)))
    const failures = eligible.slice(0, level === 'recommended' ? 3 : undefined)
    if (!failures.length)
      continue
    lines.push('', heading)
    for (const { moduleLabel, item } of failures)
      lines.push(`  ${moduleLabel}: ${item.label}. ${item.detail || ''}`, `    ${item.action || item.description}`, ...(item.action ? [`    ${item.description}`] : []), `    ${item.docsUrl}`)
    if (level === 'recommended' && eligible.length > failures.length)
      lines.push(`  More optional tips: ${eligible.length - failures.length}. Open DevTools to see all tips.`)
  }
  return lines.join('\n')
}
