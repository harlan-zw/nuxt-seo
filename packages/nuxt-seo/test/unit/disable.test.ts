import type { Nuxt } from '@nuxt/schema'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import NuxtSEO from '../../src/module'

function dependenciesFor(nuxtseo: unknown, modules?: unknown[]) {
  const nuxt = { options: { ...nuxtseo === undefined ? {} : { nuxtseo }, ...modules && { modules } } } as unknown as Nuxt
  return NuxtSEO.getModuleDependencies!(nuxt)
}

async function installsBundledModules(nuxtseo: unknown, modules?: unknown[]) {
  return Object.keys(await dependenciesFor(nuxtseo, modules) || {}).includes(fileURLToPath(import.meta.resolve('@nuxtjs/sitemap')))
}

describe('nuxtseo config key', () => {
  it('installs the bundled modules by default', async () => {
    expect(await installsBundledModules(undefined)).toBe(true)
    expect(await installsBundledModules({})).toBe(true)
    expect(await installsBundledModules(undefined, ['@nuxtjs/seo'])).toBe(true)
  })

  it.each([false, { enabled: false }])('installs no bundled module with nuxtseo: %o', async (nuxtseo) => {
    expect(await dependenciesFor(nuxtseo)).toEqual({})
  })
})

describe('inline module options', () => {
  it.each([
    ['the package name', '@nuxtjs/seo'],
    ['the imported module', NuxtSEO],
  ])('installs no bundled module with enabled: false on %s', async (_, module) => {
    expect(await dependenciesFor(undefined, [[module, { enabled: false }]])).toEqual({})
  })

  it('lets inline options override the nuxtseo key', async () => {
    expect(await installsBundledModules({ enabled: false }, [['@nuxtjs/seo', { enabled: true }]])).toBe(true)
    expect(await installsBundledModules({ enabled: false }, [['@nuxtjs/seo', {}]])).toBe(false)
  })

  it('installs no bundled module with nuxtseo: false, whatever the inline options', async () => {
    expect(await dependenciesFor(false, [['@nuxtjs/seo', { enabled: true }]])).toEqual({})
  })

  it('ignores inline options of other modules', async () => {
    expect(await installsBundledModules(undefined, [['@nuxtjs/sitemap', { enabled: false }]])).toBe(true)
  })
})
