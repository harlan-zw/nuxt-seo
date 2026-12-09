#!/usr/bin/env node
// Sync the shared CI workflows into every module repository.
//   pnpm sync:workflows             write the files
//   pnpm sync:workflows --dry-run   print a diff per repository and write nothing
import { execSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import process from 'node:process'

const HOME_RE = /^~/
const ROOT = dirname(new URL(import.meta.url).pathname)
const ACTIONS_DIR = resolve(ROOT, '..', '.github', 'actions')
const WORKFLOWS_DIR = resolve(ROOT, 'workflows')
const args = process.argv.slice(2)
const unknownArgs = args.filter(arg => arg !== '--dry-run')
if (unknownArgs.length) {
  console.error(`Unknown arguments: ${unknownArgs.join(' ')}. Use --dry-run or no arguments.`)
  process.exit(1)
}
const DRY_RUN = args.includes('--dry-run')

const PACKAGE_SIZE = ['package-size.yml', 'package-size-comment.yml', 'actions/package-size-report']

// Module repos relative to ~/pkg.
// - `inputs`: per workflow file, lines appended after its final `uses:` line, for the
//   repository's own reusable workflow inputs. Indent them to sit under the job.
// - `owns`: files the repository maintains by hand. The sync leaves them alone.
const MODULES = [
  { path: '~/pkg/nuxt-robots' },
  {
    path: '~/pkg/sitemap',
    inputs: {
      'test.yml': `
    with:
      test-command: pnpm test:ci
      vitest-e2e-shards: true
      paths-ignore: |
        **/*.md
        docs/**`,
    },
    // release.yml also publishes sitemapd from `sitemapd-v*` tags.
    owns: ['release.yml'],
  },
  // test.yml has extra jobs (packed install, Takumi, ffmpeg, browser, peers).
  { path: '~/pkg/og-image', monorepo: true, owns: ['test.yml'] },
  {
    path: '~/pkg/nuxt-schema-org',
    inputs: {
      'test.yml': `
    with:
      playwright: false
      test-command: pnpm test:run`,
    },
    // nightly.yml also has a workflow_dispatch trigger.
    owns: ['nightly.yml'],
  },
  {
    path: '~/pkg/nuxt-seo-utils',
    inputs: {
      'test.yml': `
    # No browser tests here; skip the ~183MB arm64 Chromium download that stalls
    # on cdn.playwright.dev whenever the lockfile cache key misses.
    with:
      playwright: false
      # The root vitest projects exclude **/__runtime__/**. Run the i18n runtime
      # suite after prepare:fixtures so the fallback title fix stays covered.
      test-command: pnpm test && pnpm test:runtime:i18n`,
      'nightly.yml': `
    with:
      publish-packages: --pnpm`,
    },
    // release.yml skips tags whose version is already on npm.
    owns: ['release.yml'],
  },
  {
    path: '~/pkg/nuxt-link-checker',
    inputs: {
      'test.yml': `
    with:
      playwright: false`,
      'nightly.yml': `
    with:
      publish-packages: --pnpm`,
    },
  },
  {
    path: '~/pkg/nuxt-site-config',
    monorepo: true,
    inputs: {
      'test.yml': `
    with:
      test-command: pnpm build && pnpm test
      playwright: false`,
      'nightly.yml': `
    with:
      publish-packages: ./packages/module ./packages/kit ./packages/site-config`,
    },
  },
  {
    path: '~/pkg/nuxt-skew-protection',
    monorepo: true,
    inputs: {
      'test.yml': `
    with:
      redis: true
      paths-ignore: '**/README.md'`,
    },
    owns: PACKAGE_SIZE,
  },
  // test.yml has extra E2E and Postgres jobs. release.yml and nightly.yml check
  // the packed manifest before they publish.
  {
    path: '~/pkg/nuxt-ai-ready',
    owns: ['test.yml', 'release.yml', 'nightly.yml', ...PACKAGE_SIZE],
  },
]

// Workflows copied from scripts/workflows, plus the module's `inputs` for each.
const SHARED_FILES = [
  'test.yml',
  'nightly.yml',
  'package-size.yml',
  'package-size-comment.yml',
]
const SHARED_ACTIONS = ['package-size-report']

// Release template, `{{MONOREPO_WITH}}` is replaced per module
const RELEASE_TEMPLATE = `name: Release

on:
  push:
    tags:
      - 'v*'

jobs:
  release:
    permissions:
      contents: write
      id-token: write
    uses: harlan-zw/nuxt-seo/.github/workflows/reusable-release.yml@main{{MONOREPO_WITH}}
`

function expandHome(p) {
  return p.replace(HOME_RE, process.env.HOME)
}

// Print a unified diff of `from` against `to`. Each is a path, or `-` to read `input`.
function printDiff(label, from, to, input) {
  const result = spawnSync('diff', ['-u', '--label', `a/${label}`, '--label', `b/${label}`, from, to], { encoding: 'utf-8', input })
  // diff exits 0 when equal, 1 when different, and 2 on error.
  if (result.status === 2 || result.error)
    throw new Error(`diff failed for ${label}: ${result.error?.message || result.stderr}`)
  if (result.status === 1)
    process.stdout.write(result.stdout)
}

function syncFile(target, file, content) {
  const destination = resolve(target, '.github', 'workflows', file)
  if (DRY_RUN) {
    printDiff(`.github/workflows/${file}`, existsSync(destination) ? destination : '/dev/null', '-', content)
    return
  }
  mkdirSync(dirname(destination), { recursive: true })
  writeFileSync(destination, content)
  console.log(`  ${file}`)
}

function syncModule(mod) {
  const target = expandHome(mod.path)
  const owns = new Set(mod.owns || [])

  if (!existsSync(target)) {
    console.log(`  skipping ${mod.path} (not found)`)
    return
  }

  for (const file of SHARED_FILES) {
    if (owns.has(file))
      continue
    let content = readFileSync(resolve(WORKFLOWS_DIR, file), 'utf-8')
    if (mod.inputs?.[file])
      content = `${content.trimEnd()}${mod.inputs[file]}\n`
    syncFile(target, file, content)
  }

  for (const action of SHARED_ACTIONS) {
    if (owns.has(`actions/${action}`))
      continue
    const src = resolve(ACTIONS_DIR, action)
    const destination = resolve(target, '.github', 'actions', action)
    if (DRY_RUN) {
      for (const file of readdirSync(src, { recursive: true }).sort()) {
        const from = resolve(destination, file)
        if (!statSync(resolve(src, file)).isDirectory())
          printDiff(`.github/actions/${action}/${file}`, existsSync(from) ? from : '/dev/null', resolve(src, file))
      }
      continue
    }
    mkdirSync(dirname(destination), { recursive: true })
    cpSync(src, destination, { force: true, recursive: true })
    console.log(`  actions/${action}`)
  }

  if (owns.has('release.yml'))
    return
  const monorepoWith = mod.monorepo
    ? '\n    with:\n      monorepo: true'
    : ''
  syncFile(target, 'release.yml', RELEASE_TEMPLATE.replace('{{MONOREPO_WITH}}', monorepoWith))
}

const sharedSources = SHARED_FILES.map(f => resolve(WORKFLOWS_DIR, f))
const sharedActionSources = SHARED_ACTIONS.map(action => resolve(ACTIONS_DIR, action, 'action.yml'))
const missing = [...sharedSources, ...sharedActionSources].filter(f => !existsSync(f))
if (missing.length) {
  console.error('Missing source workflow files:', missing)
  process.exit(1)
}

console.log(DRY_RUN ? 'Dry run: diff per module, nothing is written.\n' : 'Syncing workflows to modules...\n')

for (const mod of MODULES) {
  console.log(`# ${mod.path}`)
  syncModule(mod)
  console.log('')
}

if (!DRY_RUN) {
  // Show git status for each module
  console.log('Changes:')
  for (const mod of MODULES) {
    const target = expandHome(mod.path)
    if (!existsSync(target))
      continue
    const status = execSync('git diff --stat .github/', { cwd: target, encoding: 'utf-8' }).trim()
    if (status) {
      console.log(`  ${mod.path}:`)
      console.log(`    ${status.split('\n').join('\n    ')}`)
    }
    else {
      console.log(`  ${mod.path}: up to date`)
    }
  }
}
