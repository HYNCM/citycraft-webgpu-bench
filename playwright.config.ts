import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

const MAC_CHROME =
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const envChrome = (globalThis as { process?: { env?: Record<string, string | undefined> } })
  .process?.env?.CHROME_PATH;
const isCi = Boolean(
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
    ?.CI,
);

const resolvedExecutablePath =
  envChrome && existsSync(envChrome)
    ? envChrome
    : existsSync(MAC_CHROME)
      ? MAC_CHROME
      : undefined;

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 240_000,
  expect: {
    timeout: 20_000,
  },
  fullyParallel: false,
  workers: 1,
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
    ['json', { outputFile: 'docs/results/latest/playwright-results.json' }],
  ],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    viewport: { width: 1440, height: 900 },
    headless: true,
    acceptDownloads: true,
    launchOptions: {
      ...(resolvedExecutablePath
        ? { executablePath: resolvedExecutablePath }
        : { channel: 'chrome' }),
      args: [
        '--headless=new',
        '--enable-unsafe-webgpu',
        '--ignore-gpu-blocklist',
      ],
    },
  },
  webServer: {
    command:
      './node_modules/.bin/vite preview --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !isCi,
    timeout: 30_000,
  },
});
