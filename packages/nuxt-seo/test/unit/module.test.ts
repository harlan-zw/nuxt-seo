import type { Nuxt } from '@nuxt/schema'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import NuxtSEO from '../../src/module'

interface InstalledModule { meta: { name: string, version?: string, disabled?: boolean, compatibility?: { nuxt: string } } }

/**
 * A Nuxt stand-in whose module directory holds the given package versions, the copies the app
 * resolves and loads.
 */
function createNuxt(version: string, packages: Record<string, string> = {}, directory = 'node_modules') {
  const modulesDir = join(mkdtempSync(join(tmpdir(), 'nuxt-seo-')), directory)
  for (const [name, pkgVersion] of Object.entries(packages)) {
    mkdirSync(join(modulesDir, name), { recursive: true })
    writeFileSync(join(modulesDir, name, 'package.json'), JSON.stringify({ name, version: pkgVersion, main: 'index.mjs' }))
    writeFileSync(join(modulesDir, name, 'index.mjs'), 'export default () => {}')
  }
  const hooks = new Map<string, Array<() => unknown>>()
  return {
    _version: version,
    options: {
      _requiredModules: {},
      _installedModules: [] as InstalledModule[],
      // Nuxt's default. With it, an incompatible `meta.compatibility` only warns and skips.
      experimental: { enforceModuleCompatibility: false },
      modulesDir: [modulesDir],
      typescript: { hoist: [] as string[] },
    },
    hook(name: string, fn: () => unknown) {
      hooks.set(name, [...(hooks.get(name) || []), fn])
      return () => {}
    },
    async callHook(name: string) {
      for (const fn of hooks.get(name) || [])
        await fn()
    },
  }
}

async function install(nuxt: ReturnType<typeof createNuxt>, installed: InstalledModule[] = [], enabled = true) {
  await NuxtSEO({ enabled, tips: true }, nuxt as unknown as Nuxt)
  nuxt.options._installedModules.push(...installed)
  await nuxt.callHook('modules:done')
}

describe('nuxt version', () => {
  it.each(['3.21.11', '4.0.3', '4.5.2', '4.6.0'])('stops the build on unsupported Nuxt %s', async (version) => {
    await expect(install(createNuxt(version))).rejects.toThrow(
      `[@nuxtjs/seo] Nuxt ${version} is not supported. @nuxtjs/seo requires Nuxt \`^4.6.1 || ^5.0.0\`. To upgrade Nuxt, run \`npx nuxt upgrade\`.`,
    )
  })

  // This test runs @nuxt/kit 4.6.1, which strips a nightly suffix such as `-2610061032-c7ad8cd`
  // before the range check. Nuxt 5 nightly kits keep it, so the nightly reaches the range as a
  // prerelease. `5.0.0-rc.1` reaches the range as a prerelease on every kit.
  it.each(['4.6.1', '5.0.0', '5.0.0-2610061032-c7ad8cd', '5.0.0-rc.1'])('installs on Nuxt %s', async (version) => {
    await expect(install(createNuxt(version))).resolves.toBeUndefined()
  })

  it('stops the build when Nuxt skips a bundled module for its own Nuxt range', async () => {
    await expect(install(createNuxt('4.6.1'), [
      { meta: { name: 'nuxt-og-image', version: '7.1.0', compatibility: { nuxt: '^4.7.0 || ^5.0.0' } } },
    ])).rejects.toThrow('Nuxt 4.6.1 skipped `nuxt-og-image`, which requires Nuxt `^4.7.0 || ^5.0.0`. To upgrade Nuxt, run `npx nuxt upgrade`.')
  })

  it('accepts a bundled module whose Nuxt range matches', async () => {
    await expect(install(createNuxt('4.6.1'), [
      { meta: { name: 'nuxt-og-image', version: '7.1.1', compatibility: { nuxt: '^4.6.1 || ^5.0.0-0' } } },
    ])).resolves.toBeUndefined()
  })
})

describe('loaded submodule version', () => {
  it.each([
    ['nuxt-ai-ready', '3.6.0', '3.6.1'],
    ['nuxt-og-image', '7.1.0', '7.1.1'],
    ['nuxt-schema-org', '7.1.0', '7.1.1'],
    ['nuxt-skew-protection', '2.0.5', '2.0.6'],
  ])('rejects %s below its minimum version', async (name, oldVersion, fixedVersion) => {
    const nuxt = createNuxt('4.6.1', { [name]: oldVersion })
    await expect(install(nuxt, [{ meta: { name, version: fixedVersion } }]))
      .rejects
      .toThrow(`\`${name}\` version (\`${oldVersion}\`) does not satisfy \`>=${fixedVersion}\``)
  })
  it('checks custom module directories in the configured search order', async () => {
    const nuxt = createNuxt('4.6.1', { '@nuxtjs/sitemap': '9.2.0' }, 'custom_modules')
    const root = createNuxt('4.6.1', { '@nuxtjs/sitemap': '8.0.0' })
    nuxt.options.modulesDir.push(...root.options.modulesDir)
    await expect(install(nuxt, [{ meta: { name: '@nuxtjs/sitemap', version: '8.9.9' } }])).resolves.toBeUndefined()
  })

  it('uses installed metadata when the first resolved package has no version', async () => {
    const nuxt = createNuxt('4.6.1', { '@nuxtjs/sitemap': '9.2.0' }, 'custom_modules')
    const root = createNuxt('4.6.1', { '@nuxtjs/sitemap': '8.0.0' })
    writeFileSync(join(nuxt.options.modulesDir[0]!, '@nuxtjs/sitemap/package.json'), JSON.stringify({ name: '@nuxtjs/sitemap' }))
    nuxt.options.modulesDir.push(...root.options.modulesDir)
    await expect(install(nuxt, [{ meta: { name: '@nuxtjs/sitemap', version: '9.2.0' } }])).resolves.toBeUndefined()
  })

  it('skips missing custom directories and rejects malformed package metadata', async () => {
    const nuxt = createNuxt('4.6.1', { '@nuxtjs/sitemap': '9.2.0' }, 'custom_modules')
    nuxt.options.modulesDir.unshift(join(nuxt.options.modulesDir[0]!, 'missing'))
    writeFileSync(join(nuxt.options.modulesDir[1]!, '@nuxtjs/sitemap/package.json'), '{malformed')
    await expect(install(nuxt, [{ meta: { name: '@nuxtjs/sitemap', version: '9.2.0' } }])).rejects.toThrow(/JSON/)
  })

  it('fails when the copy the app loads is older than the requirement', async () => {
    const nuxt = createNuxt('4.6.1', { '@nuxtjs/sitemap': '7.3.1', '@nuxtjs/robots': '6.1.5' })
    await expect(install(nuxt, [
      { meta: { name: '@nuxtjs/sitemap', version: '7.3.0' } },
      { meta: { name: '@nuxtjs/robots', version: '6.1.5' } },
    ])).rejects.toThrow('`@nuxtjs/sitemap` version (`7.3.1`) does not satisfy `>=9.2.0`')
  })

  it('reads the package version, not a lagging module.json version', async () => {
    const nuxt = createNuxt('4.6.1', { '@nuxtjs/sitemap': '9.2.0' })
    await expect(install(nuxt, [
      { meta: { name: '@nuxtjs/sitemap', version: '8.9.9' } },
    ])).resolves.toBeUndefined()
  })

  it('falls back to the reported version when the app cannot resolve the package', async () => {
    await expect(install(createNuxt('4.6.1'), [
      { meta: { name: 'nuxt-schema-org', version: '4.9.0' } },
    ])).rejects.toThrow('`nuxt-schema-org` version (`4.9.0`) does not satisfy `>=7.1.1`')
  })

  it('checks optional modules only when the app installs them', async () => {
    await expect(install(createNuxt('4.6.1', { '@nuxtjs/i18n': '9.5.6' }), [
      { meta: { name: '@nuxtjs/i18n', version: '9.5.6' } },
    ])).rejects.toThrow('`@nuxtjs/i18n` version (`9.5.6`) does not satisfy `>=10.0`')
    await expect(install(createNuxt('4.6.1', { '@nuxtjs/i18n': '9.5.6' }))).resolves.toBeUndefined()
  })

  it('skips a disabled submodule', async () => {
    await expect(install(createNuxt('4.6.1', { 'nuxt-og-image': '6.4.0' }), [
      { meta: { name: 'nuxt-og-image', version: '6.4.0', disabled: true, compatibility: { nuxt: '^4.6.1 || ^5.0.0' } } },
    ])).resolves.toBeUndefined()
  })
})

describe('disabled', () => {
  it('skips the version checks with enabled: false', async () => {
    await expect(install(createNuxt('4.5.2'), [], false)).resolves.toBeUndefined()
    await expect(install(createNuxt('4.6.1', { '@nuxtjs/sitemap': '7.3.1' }), [
      { meta: { name: '@nuxtjs/sitemap', version: '7.3.1' } },
    ], false)).resolves.toBeUndefined()
  })
})
