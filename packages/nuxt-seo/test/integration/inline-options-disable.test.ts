import { createResolver, loadNuxt } from '@nuxt/kit'
import { expect, it } from 'vitest'

const { resolve } = createResolver(import.meta.url)

it('installs no bundled module with inline enabled: false', async () => {
  const nuxt = await loadNuxt({ cwd: resolve('../fixtures/inline-disabled'), dev: false, ready: true })
  const installed = nuxt.options._installedModules.map(({ meta }) => meta.name)
  await nuxt.close()
  expect(installed).toContain('nuxtseo')
  expect(installed).not.toContain('@nuxtjs/sitemap')
  expect(installed).not.toContain('nuxt-site-config')
}, 60_000)
