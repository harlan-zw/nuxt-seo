import type { Nuxt } from '@nuxt/schema'
import { mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadNuxt } from '@nuxt/kit'
import { describe, expect, it } from 'vitest'
import NuxtSEO from '../../src/module'

const bundledModules = [
  '@nuxtjs/robots',
  '@nuxtjs/sitemap',
  'nuxt-link-checker',
  'nuxt-og-image',
  'nuxt-schema-org',
  'nuxt-seo-utils',
  'nuxt-site-config',
  'nuxt-skew-protection',
  'nuxt-ai-ready',
]

describe('bundled module dependencies', () => {
  // When `modules` receives the imported module function, Nuxt resolves a bare dependency name
  // from the app root. Each bundled module must name the copy that @nuxtjs/seo installs.
  it('declares each bundled module by the path @nuxtjs/seo resolves', async () => {
    const dependencies = await NuxtSEO.getModuleDependencies!({ options: {} } as Nuxt)
    const installed = Object.entries(dependencies)
      .filter(([, meta]) => meta?.optional !== true)
      .map(([name]) => name)
    expect(installed.sort()).toEqual(bundledModules.map(name => fileURLToPath(import.meta.resolve(name))).sort())
  })

  async function withApp(extraModules: string[], check: (nuxt: Nuxt) => void) {
    const cwd = await mkdtemp(join(tmpdir(), 'nuxt-seo-dependencies-'))
    try {
      await symlink(fileURLToPath(new URL('../../node_modules', import.meta.url)), join(cwd, 'node_modules'), 'dir')
      const nuxt = await loadNuxt({
        cwd,
        overrides: {
          dev: false,
          devtools: false,
          site: { url: 'https://nuxtseo.com', name: 'Nuxt SEO' },
          modules: [fileURLToPath(new URL('../../src/module.ts', import.meta.url)), ...extraModules],
        },
      })
      try {
        check(nuxt)
      }
      finally {
        await nuxt.close()
      }
    }
    finally {
      await rm(cwd, { recursive: true })
    }
  }

  it.each([
    ['only @nuxtjs/seo', []],
    ['nuxt-skew-protection by name as well', ['nuxt-skew-protection']],
  ])('applies the Skew Protection defaults when the app lists %s', async (_, extraModules) => {
    await withApp(extraModules, (nuxt) => {
      expect(nuxt.options.skewProtection).toMatchObject({ updateStrategy: 'polling', cookie: false })
    })
  }, 60_000)

  it('maps the types of each bundled module by package name', async () => {
    await withApp([], (nuxt) => {
      expect(nuxt.options.typescript.hoist).toEqual(expect.arrayContaining(bundledModules))
    })
  }, 60_000)
})
