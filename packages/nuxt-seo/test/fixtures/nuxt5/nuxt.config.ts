import { resolve } from 'node:path'
import { defineNuxtModule } from '@nuxt/kit'
import { setupNitroRuntimeCompatibility } from 'nuxtseo-shared/kit'

const NitroCompatibility = defineNuxtModule({
  meta: { name: 'nitro3-fixture-compatibility' },
  setup(_options, nuxt) {
    setupNitroRuntimeCompatibility(nuxt)
  },
})

export default defineNuxtConfig({
  vite: { resolve: { dedupe: ['nuxt', 'vue', 'vue-router'] } },
  extends: ['../nitro-parity'],
  workspaceDir: import.meta.dirname,
  modulesDir: [resolve(import.meta.dirname, 'node_modules')],
  nitro: { traceDeps: ['@takumi-rs/core*'] },

  // This fixture pins its own module versions. List them first, so Nuxt installs these copies and
  // skips the ones that the linked @nuxtjs/seo resolves from the workspace.
  modules: [
    NitroCompatibility,
    '@nuxtjs/robots',
    '@nuxtjs/sitemap',
    'nuxt-ai-ready',
    'nuxt-link-checker',
    'nuxt-og-image',
    'nuxt-schema-org',
    'nuxt-seo-utils',
    'nuxt-site-config',
    'nuxt-skew-protection',
    '@nuxtjs/seo',
  ],

  runtimeConfig: {
    fixtureMarker: 'nitro-3',
  },
})
