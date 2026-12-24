import { afterEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { switchToModule } from '../composables/modules'

vi.mock('@nuxt/devtools-kit/iframe-client', () => ({ onDevtoolsClientConnected: vi.fn() }))
vi.mock('../composables/state', () => ({ isConnected: ref(true) }))

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('switchToModule', () => {
  // nuxtseo-devtools-host registers each module's tab as `nuxt-seo-<slug>`
  it.each([
    ['nuxt-robots', 'nuxt-seo-robots'],
    ['sitemap', 'nuxt-seo-sitemap'],
    ['nuxt-og-image', 'nuxt-seo-og-image'],
    ['nuxt-schema-org', 'nuxt-seo-schema-org'],
    ['nuxt-seo-utils', 'nuxt-seo-seo-utils'],
    ['nuxt-link-checker', 'nuxt-seo-link-checker'],
    ['nuxt-site-config', 'nuxt-seo-site-config'],
    ['nuxt-ai-ready', 'nuxt-seo-ai-ready'],
    ['nuxt-skew-protection', 'nuxt-seo-skew-protection'],
  ])('opens the registered tab for %s', (name, tab) => {
    const iframe = { src: '' }
    vi.stubGlobal('window', { parent: { __NUXT_DEVTOOLS__: { host: { getIframe: () => iframe } } } })

    switchToModule(name)

    expect(iframe.src).toBe(`/__nuxt_devtools__/client/modules/custom-${tab}`)
  })
})
