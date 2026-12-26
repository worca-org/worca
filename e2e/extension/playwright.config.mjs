import { defineConfig } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { specIgnores } from '../../tools/quarantine.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const TIMEOUT_THE_EMULATED_LINUX_RENDER_NEEDS_MS = 120_000;
export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.mjs$/,
  testIgnore: specIgnores(ROOT, process.env),
  timeout: TIMEOUT_THE_EMULATED_LINUX_RENDER_NEEDS_MS,
  workers: 1,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]] : 'list',
  outputDir: 'test-results',
  snapshotPathTemplate: '{testDir}/__screenshots__/{arg}-{platform}{ext}',
  expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.01, animations: 'disabled', caret: 'hide' } },
  use: { trace: 'retain-on-failure' },
});
