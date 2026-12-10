import type { AutoI18nConfig } from '../../src/i18n'
import type { RuntimeI18nConfig } from '../../src/i18n-runtime'
import { describe, expect, it } from 'vitest'
import { toRuntimeI18nConfig } from '../../src/i18n'
import { computeLocaleAlternates, localePath, resolveCanonicalLocaleDomain, resolveI18nDomain, resolveLocaleAlternates, resolveLocaleFromRoute } from '../../src/i18n-runtime'

const en = { code: 'en', hreflang: 'en' }
const fr = { code: 'fr', hreflang: 'fr-FR' }
const de = { code: 'de', hreflang: 'de-DE' }

const prefixExceptDefault: RuntimeI18nConfig = {
  defaultLocale: 'en',
  strategy: 'prefix_except_default',
  locales: [en, fr],
}

const paths = (route: string, i18n: RuntimeI18nConfig) => computeLocaleAlternates(route, i18n).map(a => a.path)

describe('resolveCanonicalLocaleDomain', () => {
  it('prefers the configured canonical domain', () => {
    expect(resolveCanonicalLocaleDomain({
      ...en,
      domain: 'legacy.example.com',
      domains: ['alias.example.com'],
      defaultForDomains: ['canonical.example.com'],
    })).toBe('canonical.example.com')
  })

  it('falls back to the default locale domain for a domainless locale', () => {
    expect(resolveCanonicalLocaleDomain(fr, {
      ...en,
      domain: 'example.com',
    })).toBe('example.com')
  })
})

describe('resolveLocaleFromRoute', () => {
  it('strips the prefix to find the locale', () => {
    expect(resolveLocaleFromRoute('/fr/about', prefixExceptDefault)).toEqual({ locale: 'fr', basePath: '/about' })
  })

  it('falls back to the default locale when unprefixed', () => {
    expect(resolveLocaleFromRoute('/about', prefixExceptDefault)).toEqual({ locale: 'en', basePath: '/about' })
  })

  it('handles a bare locale root', () => {
    expect(resolveLocaleFromRoute('/fr', prefixExceptDefault)).toEqual({ locale: 'fr', basePath: '/' })
  })

  it('preserves trailing slashes while stripping a locale prefix', () => {
    expect(resolveLocaleFromRoute('/fr/about/?preview=true', prefixExceptDefault))
      .toEqual({ locale: 'fr', basePath: '/about/?preview=true' })
  })

  it('resolves prefixes without treating query or hash text as route segments', () => {
    expect(resolveLocaleFromRoute('/fr/about?preview=true#intro', prefixExceptDefault))
      .toEqual({ locale: 'fr', basePath: '/about?preview=true#intro' })
    expect(resolveLocaleFromRoute('/fr?preview=true', prefixExceptDefault))
      .toEqual({ locale: 'fr', basePath: '/?preview=true' })
  })

  it('never strips a prefix under no_prefix', () => {
    const i18n: RuntimeI18nConfig = { ...prefixExceptDefault, strategy: 'no_prefix' }
    expect(resolveLocaleFromRoute('/fr/about', i18n)).toEqual({ locale: 'en', basePath: '/fr/about' })
  })

  it('resolves no-prefix locales from their request host', () => {
    const i18n: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      strategy: 'no_prefix',
      differentDomains: true,
      locales: [
        { ...en, domain: 'https://example.com' },
        { ...fr, domain: 'fr.example.com' },
      ],
    }
    expect(resolveLocaleFromRoute('/about', i18n, { host: 'fr.example.com' }))
      .toEqual({ locale: 'fr', basePath: '/about' })
  })
})

describe('localePath', () => {
  it('leaves the default locale unprefixed under prefix_except_default', () => {
    expect(localePath('/about', 'en', prefixExceptDefault)).toBe('/about')
    expect(localePath('/about', 'fr', prefixExceptDefault)).toBe('/fr/about')
  })

  it('normalizes paths without a leading slash', () => {
    expect(localePath('about', 'fr', prefixExceptDefault)).toBe('/fr/about')
  })

  it('prefixes every locale under prefix', () => {
    const i18n: RuntimeI18nConfig = { ...prefixExceptDefault, strategy: 'prefix' }
    expect(localePath('/about', 'en', i18n)).toBe('/en/about')
    expect(localePath('/', 'fr', i18n)).toBe('/fr')
  })

  it('leaves a domain default locale unprefixed', () => {
    const i18n: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      multiDomainLocales: true,
      locales: [
        { ...en, domains: ['example.com'] },
        { ...fr, domains: ['fr.example.com'], defaultForDomains: ['fr.example.com'] },
      ],
    }
    expect(localePath('/about', 'fr', i18n, { host: 'fr.example.com' })).toBe('/about')
  })
})

describe('computeLocaleAlternates', () => {
  it('reports whether translated pages or strategy arithmetic resolved the route', () => {
    expect(resolveLocaleAlternates('/about', prefixExceptDefault)._tag).toBe('strategy')
    expect(resolveLocaleAlternates('/about', {
      ...prefixExceptDefault,
      pages: {
        about: { en: '/about', fr: '/a-propos' },
      },
    })._tag).toBe('pages')
  })

  it('prefixes when no route table is configured', () => {
    expect(paths('/about', prefixExceptDefault)).toEqual(['/about', '/fr/about'])
  })

  it('resolves a route the table has no entry for', () => {
    const i18n: RuntimeI18nConfig = { ...prefixExceptDefault, pages: { about: { en: '/about', fr: '/a-propos' } } }
    expect(paths('/contact', i18n)).toEqual(['/contact', '/fr/contact'])
  })

  it('does not localize a route disabled as an entire pages entry', () => {
    const i18n: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      pages: {
        unlocalized: { _tag: 'unlocalized', path: '/unlocalized' },
      },
    }
    expect(resolveLocaleAlternates('/unlocalized', i18n)).toEqual({
      _tag: 'pages',
      alternates: [{ code: 'en', hreflang: 'en', path: '/unlocalized' }],
    })
    expect(resolveLocaleAlternates('/unlocalized', { ...i18n, strategy: 'prefix' })).toEqual({
      _tag: 'pages',
      alternates: [{ code: 'en', hreflang: 'en', path: '/unlocalized' }],
    })
    expect(resolveLocaleAlternates('/unlocalized', { ...i18n, strategy: 'no_prefix' })).toEqual({
      _tag: 'pages',
      alternates: [{ code: 'en', hreflang: 'en', path: '/unlocalized' }],
    })
  })

  it('does not localize descendants of an unlocalized route tree', () => {
    const i18n: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      pages: {
        admin: { _tag: 'unlocalized', path: '/admin', subtree: true },
      },
    }
    expect(resolveLocaleAlternates('/admin/users', i18n)).toEqual({
      _tag: 'pages',
      alternates: [{ code: 'en', hreflang: 'en', path: '/admin/users' }],
    })
  })

  it('does not treat an unlocalized leading locale segment as a prefix', () => {
    const i18n: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      pages: {
        frenchLegal: { _tag: 'unlocalized', path: '/fr/legal' },
      },
    }
    expect(resolveLocaleAlternates('/fr/legal', i18n)).toEqual({
      _tag: 'pages',
      alternates: [{ code: 'en', hreflang: 'en', path: '/fr/legal' }],
    })
  })

  it('does not let an unlocalized entry enable unrelated no-prefix translations', () => {
    const i18n: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      strategy: 'no_prefix',
      pages: {
        about: { en: '/about', fr: '/a-propos' },
        unlocalized: { _tag: 'unlocalized', path: '/unlocalized' },
      },
    }

    expect(paths('/about', i18n)).toEqual(['/about', '/about'])
    expect(computeLocaleAlternates('/about', i18n, { locale: 'en' }).map(alternate => alternate.path))
      .toEqual(['/about', '/a-propos'])
  })
})

describe('computeLocaleAlternates with translated routes', () => {
  const translated: RuntimeI18nConfig = {
    ...prefixExceptDefault,
    pages: {
      'about': { en: '/about', fr: '/a-propos' },
      'blog': { en: '/blog', fr: '/journal' },
      'blog-slug': { en: '/blog/[slug]', fr: '/journal/[slug]' },
      'docs-path': { en: '/docs/[...path]', fr: '/documentation/[...path]' },
      'legal': { en: '/legal', fr: false },
    },
  }

  it('uses the translated slug instead of prefixing the default one', () => {
    expect(computeLocaleAlternates('/about', translated)).toEqual([
      { code: 'en', hreflang: 'en', path: '/about' },
      { code: 'fr', hreflang: 'fr-FR', path: '/fr/a-propos' },
    ])
  })

  it('translates the pathname while preserving query and hash suffixes', () => {
    expect(paths('/about?preview=true#intro', translated))
      .toEqual(['/about?preview=true#intro', '/fr/a-propos?preview=true#intro'])
  })

  it('preserves trailing slashes from resolved route patterns', () => {
    const trailingSlash: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      pages: { about: { en: '/about/', fr: '/a-propos/' } },
    }
    expect(paths('/about/', trailingSlash)).toEqual(['/about/', '/fr/a-propos/'])
  })

  it('resolves back from a translated route to the default one', () => {
    expect(paths('/fr/a-propos', translated)).toEqual(['/about', '/fr/a-propos'])
  })

  it('carries dynamic params across locales in both directions', () => {
    expect(paths('/blog/hello-world', translated)).toEqual(['/blog/hello-world', '/fr/journal/hello-world'])
    expect(paths('/fr/journal/hello-world', translated)).toEqual(['/blog/hello-world', '/fr/journal/hello-world'])
  })

  it('matches dynamic patterns from resolved Nuxt routes', () => {
    const resolved: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      pages: {
        'blog-slug': { en: '/blog/:slug()', fr: '/articles/[slug]' },
      },
    }
    expect(paths('/blog/hello-world', resolved)).toEqual(['/blog/hello-world', '/fr/articles/hello-world'])
  })

  it('does not backtrack on malformed Vue Router patterns', () => {
    const malformed = `/blog/:slug(${'\\('.repeat(24)}`
    const resolved: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      pages: {
        'blog-slug': { en: malformed, fr: '/articles/[slug]' },
      },
    }
    const startedAt = performance.now()
    expect(paths('/blog/hello-world', resolved)).toEqual(['/blog/hello-world', '/fr/blog/hello-world'])
    expect(performance.now() - startedAt).toBeLessThan(500)
  })

  it('bounds backtracking across adjacent embedded params', () => {
    const params = Array.from({ length: 9 }, (_, index) => `:p${index}()`).join('')
    const resolved: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      pages: {
        adversarial: { en: `/${params}Z`, fr: '/articles/[p0]' },
      },
    }
    const startedAt = performance.now()
    expect(paths(`/${'a'.repeat(25)}`, resolved)).toEqual([
      `/${'a'.repeat(25)}`,
      `/fr/${'a'.repeat(25)}`,
    ])
    expect(performance.now() - startedAt).toBeLessThan(500)
  })

  it('carries catch-all params across locales', () => {
    expect(paths('/docs/guide/getting-started', translated))
      .toEqual(['/docs/guide/getting-started', '/fr/documentation/guide/getting-started'])
  })

  it('matches a catch-all with no segments', () => {
    expect(paths('/docs', translated)).toEqual(['/docs', '/fr/documentation'])
    expect(paths('/fr/documentation', translated)).toEqual(['/docs', '/fr/documentation'])
  })

  it('carries optional params across locales', () => {
    const optional: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      pages: { 'blog-slug': { en: '/blog/[[slug]]', fr: '/journal/[[slug]]' } },
    }
    expect(paths('/blog/hello', optional)).toEqual(['/blog/hello', '/fr/journal/hello'])
    expect(paths('/blog', optional)).toEqual(['/blog', '/fr/journal'])
  })

  it('omits locales the page is disabled for', () => {
    expect(computeLocaleAlternates('/legal', translated)).toEqual([
      { code: 'en', hreflang: 'en', path: '/legal' },
    ])
  })

  it('does not confuse a listing route with its detail route', () => {
    expect(paths('/blog', translated)).toEqual(['/blog', '/fr/journal'])
  })

  it('prefers an exact route over an optional sibling', () => {
    const shadowed: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      pages: {
        'blog-slug': { en: '/blog/[[slug]]', fr: '/journal/[[slug]]' },
        'blog': { en: '/blog', fr: '/articles' },
      },
    }
    expect(paths('/blog', shadowed)).toEqual(['/blog', '/fr/articles'])
  })

  it('matches params embedded in static segments', () => {
    const embedded: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      pages: {
        'archive-entry': { en: '/archive/[year]-[slug]', fr: '/archives/[slug]-[year]' },
      },
    }
    expect(paths('/archive/2026-release-notes', embedded))
      .toEqual(['/archive/2026-release-notes', '/fr/archives/release-notes-2026'])
  })

  it('backtracks over an omitted optional segment', () => {
    const optional: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      pages: {
        editor: { en: '/articles/[[slug]]/edit', fr: '/articles/[[slug]]/modifier' },
      },
    }
    expect(paths('/articles/edit', optional)).toEqual(['/articles/edit', '/fr/articles/modifier'])
  })

  it('supports Vue Router catch-all syntax', () => {
    const catchAll: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      pages: {
        docs: { en: '/docs/:path(.*)*', fr: '/documentation/:path(.*)*' },
      },
    }
    expect(paths('/docs/guide/getting-started', catchAll))
      .toEqual(['/docs/guide/getting-started', '/fr/documentation/guide/getting-started'])
  })

  it('prefers a static entry over a dynamic one declared before it', () => {
    const shadowed: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      pages: {
        slug: { en: '/[slug]', fr: '/[slug]' },
        about: { en: '/about', fr: '/a-propos' },
      },
    }
    expect(paths('/about', shadowed)).toEqual(['/about', '/fr/a-propos'])
  })

  it('prefers a static entry over a catch-all declared before it', () => {
    const shadowed: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      pages: {
        path: { en: '/[...path]', fr: '/[...path]' },
        about: { en: '/about', fr: '/a-propos' },
      },
    }
    expect(paths('/about', shadowed)).toEqual(['/about', '/fr/a-propos'])
  })

  it('prefers a dynamic segment over a catch-all at the same depth', () => {
    const ranked: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      pages: {
        'docs-path': { en: '/docs/[...path]', fr: '/documentation/[...path]' },
        'docs-slug': { en: '/docs/[slug]', fr: '/doc/[slug]' },
      },
    }
    expect(paths('/docs/intro', ranked)).toEqual(['/docs/intro', '/fr/doc/intro'])
    expect(paths('/docs/guide/intro', ranked)).toEqual(['/docs/guide/intro', '/fr/documentation/guide/intro'])
  })

  it('keeps translations for the locales an entry does name', () => {
    const partial: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      locales: [en, fr, de],
      pages: { about: { en: '/about', fr: '/a-propos' } },
    }
    // `de` is untranslated, so it keeps the default locale's path rather than
    // the requested `/a-propos`, which exists only under `fr`.
    expect(paths('/fr/a-propos', partial)).toEqual(['/about', '/fr/a-propos', '/de/about'])
  })

  it('omits unknown locale paths when an entry names no default locale', () => {
    const partial: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      pages: { about: { fr: '/a-propos' } },
    }
    expect(paths('/fr/a-propos', partial)).toEqual(['/fr/a-propos'])
  })

  it('exposes locale domains with alternates', () => {
    const domains: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      strategy: 'no_prefix',
      differentDomains: true,
      locales: [
        { ...en, domain: 'example.com' },
        { ...fr, domain: 'fr.example.com' },
      ],
    }
    expect(computeLocaleAlternates('/about', domains)).toEqual([
      { code: 'en', hreflang: 'en', path: '/about', domain: 'example.com' },
      { code: 'fr', hreflang: 'fr-FR', path: '/about', domain: 'fr.example.com' },
    ])
  })

  it('uses each locale default domain as its canonical alternate domain', () => {
    const domains: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      strategy: 'no_prefix',
      multiDomainLocales: true,
      locales: [
        { ...en, domains: ['example.test', 'example.com'], defaultForDomains: ['example.com'] },
        { ...fr, domains: ['example.test'], defaultForDomains: ['example.test'] },
      ],
    }
    expect(computeLocaleAlternates('/about', domains, { host: 'example.test' })).toEqual([
      { code: 'en', hreflang: 'en', path: '/about', domain: 'example.com' },
      { code: 'fr', hreflang: 'fr-FR', path: '/about', domain: 'example.test' },
    ])
  })

  it('translates routes across locale domains', () => {
    const domains: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      differentDomains: true,
      locales: [
        { ...en, domain: 'example.com' },
        { ...fr, domain: 'fr.example.com' },
      ],
      pages: { about: { en: '/about', fr: '/a-propos' } },
    }
    expect(computeLocaleAlternates('/a-propos', domains, { host: 'fr.example.com' })).toEqual([
      { code: 'en', hreflang: 'en', path: '/about', domain: 'example.com' },
      { code: 'fr', hreflang: 'fr-FR', path: '/a-propos', domain: 'fr.example.com' },
    ])
  })

  it('prefixes every locale under the prefix strategy', () => {
    const prefixed: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      strategy: 'prefix',
      pages: { about: { en: '/about', fr: '/a-propos' } },
    }
    expect(paths('/en/about', prefixed)).toEqual(['/en/about', '/fr/a-propos'])
  })

  it('ignores the table under no_prefix, where each page has one URL', () => {
    const single: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      strategy: 'no_prefix',
      pages: { about: { en: '/about', fr: '/a-propos' } },
    }
    expect(paths('/about', single)).toEqual(['/about', '/about'])
    expect(computeLocaleAlternates('/about', single, { locale: 'en' }).map(alternate => alternate.path))
      .toEqual(['/about', '/a-propos'])
  })
})

describe('toRuntimeI18nConfig', () => {
  const auto: AutoI18nConfig = {
    defaultLocale: 'en',
    strategy: 'prefix_except_default',
    locales: [
      { code: 'en', _hreflang: 'en-US', _sitemap: 'en-US' },
      { code: 'fr', _hreflang: 'fr-FR', _sitemap: 'fr-FR' },
    ],
  }

  it('carries hreflang off the normalised locale', () => {
    expect(toRuntimeI18nConfig(auto).locales).toEqual([
      { code: 'en', hreflang: 'en-US', name: undefined, nativeName: undefined },
      { code: 'fr', hreflang: 'fr-FR', name: undefined, nativeName: undefined },
    ])
  })

  it('omits pages when the route table is empty', () => {
    expect(toRuntimeI18nConfig(auto)).not.toHaveProperty('pages')
    expect(toRuntimeI18nConfig({ ...auto, pages: {} })).not.toHaveProperty('pages')
  })

  it('carries the route table through when present', () => {
    const pages = { about: { en: '/about', fr: '/a-propos' } }
    expect(toRuntimeI18nConfig({ ...auto, pages }).pages).toEqual(pages)
  })

  it('carries serializable domain locale metadata through', () => {
    const config = toRuntimeI18nConfig({
      ...auto,
      differentDomains: true,
      multiDomainLocales: true,
      locales: [
        {
          code: 'en',
          _hreflang: 'en-US',
          _sitemap: 'en-US',
          language: 'en-US',
          domain: 'example.com',
          domains: ['example.com', 'example.test'],
          defaultForDomains: ['example.com'],
        },
      ],
    })
    expect(config).toMatchObject({
      differentDomains: true,
      multiDomainLocales: true,
      locales: [{
        code: 'en',
        hreflang: 'en-US',
        language: 'en-US',
        domain: 'example.com',
        domains: ['example.com', 'example.test'],
        defaultForDomains: ['example.com'],
      }],
    })
  })
})

describe('request domain routes', () => {
  const config: RuntimeI18nConfig = {
    defaultLocale: 'en',
    strategy: 'prefix_except_default',
    multiDomainLocales: true,
    locales: [
      { ...en, domains: ['en.example', 'de.example'], defaultForDomains: ['en.example'] },
      { ...de, domains: ['en.example', 'de.example'], defaultForDomains: ['de.example'] },
      { code: 'it', hreflang: 'it', domains: ['it.example'], defaultForDomains: ['it.example'] },
      fr,
    ],
  }

  it('prefixes the global default on another locale default host', () => {
    expect(localePath('/about', 'en', config, { host: 'de.example' })).toBe('/en/about')
    expect(localePath('/about', 'de', config, { host: 'de.example' })).toBe('/about')
  })

  it('falls back to the first locale served on a known host', () => {
    const locales = [
      { ...en, domains: ['en.example'] },
      { ...de, domains: ['de.example'] },
      { ...fr, domains: ['de.example'] },
    ]
    expect(resolveLocaleFromRoute('/about', { ...config, locales }, { host: 'de.example' }).locale).toBe('de')
  })

  it.each(['prefix_except_default', 'prefix_and_default'] as const)('preserves prefixes on shared hosts without a default under %s', (strategy) => {
    const ambiguous: RuntimeI18nConfig = {
      ...config,
      strategy,
      locales: [
        { ...en, domains: ['en.example'] },
        { ...de, domains: ['shared.example'] },
        { ...fr, domains: ['shared.example'] },
      ],
    }
    expect(localePath('/about', 'de', ambiguous, { host: 'shared.example' })).toBe('/de/about')
    expect(computeLocaleAlternates('/de/about', ambiguous, { host: 'shared.example', domainMode: 'request' }))
      .toEqual([
        { code: 'de', hreflang: 'de-DE', path: '/de/about' },
        { code: 'fr', hreflang: 'fr-FR', path: '/fr/about' },
      ])
    expect(resolveI18nDomain('shared.example', ambiguous).defaultLocale).toBe('en')
    expect(resolveLocaleFromRoute('/about', ambiguous, { host: 'shared.example' }).locale).toBe('de')
  })

  it.each(['https://DE.example/path?query=value', 'DE.example?query=value', '//DE.example/path'])('normalizes host URL %s', (host) => {
    expect(resolveLocaleFromRoute('/about', config, { host }).locale).toBe('de')
  })

  it('generates request-host alternates while preserving unrestricted locales', () => {
    expect(computeLocaleAlternates('/about', config, { host: 'de.example', domainMode: 'request' })).toEqual([
      { code: 'en', hreflang: 'en', path: '/en/about' },
      { code: 'de', hreflang: 'de-DE', path: '/about' },
      { code: 'fr', hreflang: 'fr-FR', path: '/fr/about' },
    ])
  })

  it('translates custom paths on the request host', () => {
    const pages = { about: { en: '/about', de: '/ueber', fr: '/a-propos', it: '/informazioni' } }
    expect(computeLocaleAlternates('/ueber?preview=1', { ...config, pages }, { host: 'de.example', domainMode: 'request' })).toEqual([
      { code: 'en', hreflang: 'en', path: '/en/about?preview=1' },
      { code: 'de', hreflang: 'de-DE', path: '/ueber?preview=1' },
      { code: 'fr', hreflang: 'fr-FR', path: '/fr/a-propos?preview=1' },
    ])
  })

  it('preserves canonical domains without request mode', () => {
    expect(computeLocaleAlternates('/about', config, { host: 'de.example' }).map(a => a.domain))
      .toEqual(['en.example', 'de.example', 'it.example', 'en.example'])
  })

  it('preserves all locales on an unknown host', () => {
    expect(computeLocaleAlternates('/about', config, { host: 'localhost:3000', domainMode: 'request' }).map(a => a.path))
      .toEqual(['/about', '/de/about', '/it/about', '/fr/about'])
  })
})

describe('resolveI18nDomain', () => {
  it.each([
    ['https://EXAMPLE.com:8443/path?query=1', 'example.com:8443'],
    ['//[::1]:3000/path', '[::1]:3000'],
    ['https://example.com?query=1', 'EXAMPLE.COM'],
  ])('matches configured %s against host %s', (domain, host) => {
    const locales = [{ ...en, domains: ['other.example'] }, { ...fr, domains: [domain] }, de]
    const result = resolveI18nDomain(host, { defaultLocale: 'en', locales })
    expect(result).toEqual({ _tag: 'known', defaultLocale: 'fr', locales: [locales[1], de] })
  })

  it('does not conflate hosts with different ports', () => {
    const config = { defaultLocale: 'en', locales: [{ ...fr, domains: ['example.com:8443'] }] }
    expect(resolveI18nDomain('example.com:443', config)).toEqual({ _tag: 'unknown', ...config })
  })

  it('prefers an explicit domain default over the first matching locale', () => {
    const locales = [{ ...en, domains: ['example.com'] }, { ...fr, domains: ['example.com'], defaultForDomains: ['example.com'] }]
    expect(resolveI18nDomain('example.com', { defaultLocale: 'en', locales }).defaultLocale).toBe('fr')
  })

  it('detects an unrestricted locale with an explicit domain default', () => {
    const config: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      multiDomainLocales: true,
      locales: [en, { ...fr, defaultForDomains: ['example.com'] }, { ...de, domains: ['example.com'] }],
    }
    expect(resolveLocaleFromRoute('/about', config, { host: 'example.com' }).locale).toBe('fr')
  })

  it('keeps an unlocalized route on the requested domain default', () => {
    const config: RuntimeI18nConfig = {
      ...prefixExceptDefault,
      multiDomainLocales: true,
      locales: [{ ...en, domains: ['en.example'] }, { ...fr, domains: ['fr.example'] }],
      pages: { legal: { _tag: 'unlocalized', path: '/legal' } },
    }
    expect(computeLocaleAlternates('/legal', config, { host: 'fr.example', domainMode: 'request' }))
      .toEqual([{ code: 'fr', hreflang: 'fr-FR', path: '/legal' }])
  })
})

it('does not invent request-host routes when the matched page is unavailable there', () => {
  const config: RuntimeI18nConfig = {
    defaultLocale: 'en',
    strategy: 'prefix_except_default',
    multiDomainLocales: true,
    locales: [{ ...en, domains: ['en.example'] }, { ...fr, domains: ['fr.example'] }],
    pages: { about: { en: false, fr: '/a-propos' } },
  }
  expect(computeLocaleAlternates('/fr/a-propos', config, { host: 'en.example', domainMode: 'request' })).toEqual([])
})
