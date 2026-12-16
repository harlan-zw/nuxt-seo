export default defineNuxtConfig({
  site: {
    name: 'Nuxt SEO Compatibility',
    description: 'Nuxt SEO compatibility fixture.',
    url: 'https://compat.example.com',
  },

  sitemap: {
    credits: false,
  },

  // Nuxt 5 defaults to Open Graph tags only, so both builds use that default.
  seo: {
    automaticTwitterTags: false,
  },

  ogImage: {
    includeTwitter: false,
    security: {
      secret: 'nuxtseo-compatibility-fixture-secret',
    },
  },

  devtools: { enabled: false },
  compatibilityDate: '2026-06-10',
})
