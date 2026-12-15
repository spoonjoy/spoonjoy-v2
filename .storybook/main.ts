import type { StorybookConfig } from '@storybook/react-vite'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// The preview's entry, as Vite names it: iframe.html runs it with a module script.
const STORYBOOK_ENTRY = /(?:^|\/)iframe-[\w-]{8}\.js$/

const config: StorybookConfig = {
  stories: [
    '../stories/**/*.mdx',
    '../stories/**/*.stories.@(js|jsx|mjs|ts|tsx)',
    // Ouro UI's stories, installed with its components; e2e/ouro opens them (playwright.ouro.config.ts).
    '../app/components/ouro/**/*.stories.@(ts|tsx)',
  ],
  addons: [
    '@storybook/addon-docs',
    '@storybook/addon-a11y',
    '@storybook/addon-vitest',
    '@storybook/addon-onboarding',
    '@storybook/addon-themes',
    '@chromatic-com/storybook',
  ],
  framework: '@storybook/react-vite',
  core: {
    builder: {
      name: '@storybook/builder-vite',
      options: {
        viteConfigPath: path.resolve(__dirname, 'vite.config.ts'),
      },
    },
  },
  viteFinal: async (config) => {
    // Storybook's internal chunks (axe, docs blocks, iframe) exceed default 500KB limit.
    // These are expected and not under our control, so we raise the threshold.
    config.build = config.build || {}
    config.build.chunkSizeWarningLimit = 1500
    // A dynamic import in another chunk can list the entry among its dependencies, and Vite's preload
    // helper would then add a modulepreload link for a file the page already ran, which WebKit reports
    // a few seconds after load as an unused preload. Keep the entry out of those lists; the other
    // dependencies still preload. scripts/check-storybook-preloads.mjs fails a build that names it.
    const preload = config.build.modulePreload
    if (preload !== false) {
      const options = typeof preload === 'object' ? preload : {}
      config.build.modulePreload = {
        ...options,
        resolveDependencies: (file, deps, context) =>
          (options.resolveDependencies?.(file, deps, context) ?? deps).filter((dep) => !STORYBOOK_ENTRY.test(dep)),
      }
    }
    return config
  },
}

export default config
