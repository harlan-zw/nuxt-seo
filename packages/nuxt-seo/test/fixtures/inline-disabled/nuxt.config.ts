import { resolve } from 'pathe'

export default defineNuxtConfig({
  // Resolve the published name to this checkout, so the fixture uses the form users write.
  alias: {
    '@nuxtjs/seo': resolve(__dirname, '../../../src/module.ts'),
  },
  modules: [
    ['@nuxtjs/seo', { enabled: false }],
  ],
  compatibilityDate: '2024-08-07',
})
