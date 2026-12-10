import type { ModuleDependencies, Nuxt } from '@nuxt/schema'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineNuxtModule, getNuxtVersion, hasNuxtCompatibility, normalizeSemanticVersion } from '@nuxt/kit'
import { satisfies } from 'semver'
import { setupDevelopmentChecks } from './setup.ts'

export interface ModuleOptions {
  /**
   * Install the bundled Nuxt SEO modules. Set to `false` to install none of them, the same as
   * `nuxtseo: false`. A module you add to `modules` yourself still installs.
   *
   * @default true
   */
  enabled: boolean
  /** Show optional configuration tips in development. Required checks stay active. */
  tips: boolean
}

/**
 * Enforced in `setup()`. Never move this range to `meta.compatibility`: on a failed check, Nuxt
 * logs `NUXT_B8013`, skips the module and lets the build pass. Each bundled module declares its
 * own range, so on an older Nuxt every one of them is skipped and no SEO route exists.
 *
 * `-0` admits Nuxt 5 prereleases and nightlies such as `5.0.0-2610061032-c7ad8cd`. A prerelease
 * sorts below `5.0.0`, and Nuxt 5 nightly kits do not strip the nightly suffix before the check.
 */
const NUXT_COMPATIBILITY = '^4.6.1 || ^5.0.0-0'

/** The supported range as `peerDependencies` and the docs state it, for the error message. */
const SUPPORTED_NUXT = '^4.6.1 || ^5.0.0'

const UPGRADE_NUXT = 'To upgrade Nuxt, run `npx nuxt upgrade`.'

async function resolveInstalledVersion(name: string, modulesDirs: string[]): Promise<string | undefined> {
  for (const dir of modulesDirs) {
    const source = await readFile(join(dir, name, 'package.json'), 'utf8').catch((error: unknown) => {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
        return undefined
      throw error
    })
    if (source === undefined)
      continue
    const metadata: unknown = JSON.parse(source)
    if (metadata && typeof metadata === 'object' && 'version' in metadata && typeof metadata.version === 'string')
      return metadata.version
    // This directory resolved the installed package. Later copies cannot supply its metadata.
    return undefined
  }
}

const moduleDependencies = {
  '@nuxtjs/robots': {
    version: '>=7.2.0',
  },
  '@nuxtjs/sitemap': {
    version: '>=9.4.0',
  },
  'nuxt-link-checker': {
    version: '>=6.1.0',
  },
  'nuxt-og-image': {
    version: '>=7.4.0',
  },
  'nuxt-schema-org': {
    version: '>=7.2.0',
  },
  'nuxt-seo-utils': {
    version: '>=9.2.0',
  },
  'nuxt-site-config': {
    version: '>=5.2.0',
  },
  'nuxt-skew-protection': {
    version: '>=2.1.0',
    defaults: { updateStrategy: 'polling', cookie: false },
  },
  'nuxt-ai-ready': {
    version: '>=3.7.0',
  },
  '@nuxtjs/i18n': {
    version: '>=10.0',
    optional: true,
  },
} satisfies ModuleDependencies

/**
 * Reads the `enabled` option that `setup()` will receive. Nuxt passes no inline options to
 * `moduleDependencies`, so read the `['@nuxtjs/seo', options]` entry from `modules` directly.
 * Inline options take precedence over the `nuxtseo` key, as in Nuxt's own merge.
 */
function isEnabled(nuxt: Nuxt): boolean {
  const config = (nuxt.options as { nuxtseo?: Partial<ModuleOptions> | false }).nuxtseo
  if (config === false)
    return false
  for (const entry of nuxt.options.modules ?? []) {
    const [module, inline] = Array.isArray(entry) ? entry : [entry]
    if (module !== '@nuxtjs/seo' && module !== NuxtSEO)
      continue
    const enabled = (inline as Partial<ModuleOptions> | undefined)?.enabled
    if (typeof enabled === 'boolean')
      return enabled
    break
  }
  return config?.enabled !== false
}

const NuxtSEO = defineNuxtModule<ModuleOptions>({
  meta: {
    name: 'nuxtseo',
  },
  moduleDependencies(nuxt) {
    // Nuxt installs dependencies before it checks whether this module is disabled, so a
    // disabled Nuxt SEO must return none.
    if (!isEnabled(nuxt))
      return {}
    // When `modules` receives the imported module function, Nuxt resolves a bare dependency name
    // from the app root. Name the copy that @nuxtjs/seo installs. Optional dependencies keep
    // their names: they name the app's own copy.
    const dependencies: ModuleDependencies = Object.fromEntries(Object.entries(moduleDependencies).map(([name, dependency]) => [
      'optional' in dependency && dependency.optional ? name : fileURLToPath(import.meta.resolve(name)),
      name === 'nuxt-skew-protection' ? { version: dependency.version } : dependency,
    ]))
    // Nuxt matches options defaults to the module key, its `meta.name` or its config key. Keep the
    // Skew Protection defaults on its package name, so they also reach a copy the app lists by name.
    if (nuxt.options.skewProtection !== false)
      dependencies['nuxt-skew-protection'] = { optional: true, defaults: moduleDependencies['nuxt-skew-protection'].defaults }
    return dependencies
  },
  defaults: {
    enabled: true,
    tips: true,
  },
  async setup(options, nuxt) {
    // `nuxtseo: false` never reaches setup. `enabled: false` installs no module, so there is
    // nothing to check.
    if (!options.enabled)
      return
    // Nuxt maps the types of a required dependency by its key. The keys are paths, so map the
    // package names of the bundled modules.
    nuxt.options.typescript.hoist.push(...Object.entries(moduleDependencies)
      .filter(([, dependency]) => !('optional' in dependency && dependency.optional))
      .map(([name]) => name))
    if (!await hasNuxtCompatibility({ nuxt: NUXT_COMPATIBILITY }, nuxt))
      throw new Error(`[@nuxtjs/seo] Nuxt ${getNuxtVersion(nuxt)} is not supported. @nuxtjs/seo requires Nuxt \`${SUPPORTED_NUXT}\`. ${UPGRADE_NUXT}`)
    setupDevelopmentChecks(nuxt, { tips: options.tips })
    // Nuxt checks each dependency version against the copy nested in @nuxtjs/seo, but loads the
    // copy the app resolves. Check the modules that actually installed. Read package.json from the
    // app's module directories first, as Nuxt does when it loads a module: a module.json version
    // can lag one release behind.
    nuxt.hook('modules:done', async () => {
      const issues: string[] = []
      for (const { meta } of nuxt.options._installedModules) {
        const requirement = moduleDependencies[meta?.name as keyof typeof moduleDependencies]
        if (!requirement || meta.disabled)
          continue
        // A bundled module can require a later Nuxt than @nuxtjs/seo. Nuxt then skips it with
        // only a warning, so its routes are missing from a build that passes.
        const nuxtRange = meta.compatibility?.nuxt
        if (nuxtRange && !await hasNuxtCompatibility({ nuxt: nuxtRange }, nuxt)) {
          issues.push(`Nuxt ${getNuxtVersion(nuxt)} skipped \`${meta.name}\`, which requires Nuxt \`${nuxtRange}\`. ${UPGRADE_NUXT}`)
          continue
        }
        const version = await resolveInstalledVersion(meta.name!, nuxt.options.modulesDir) || meta.version
        if (version && !satisfies(normalizeSemanticVersion(version), requirement.version, { includePrerelease: true }))
          issues.push(`Module \`${meta.name}\` version (\`${version}\`) does not satisfy \`${requirement.version}\` (requested by \`@nuxtjs/seo\`).`)
      }
      if (issues.length)
        throw new Error(`[@nuxtjs/seo] ${issues.join('\n')}`)
    })
  },
})

export default NuxtSEO
