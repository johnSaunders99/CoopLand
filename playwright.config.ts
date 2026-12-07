import { defineConfig } from '@playwright/test';
export default defineConfig({ testDir: 'test/e2e', use:{trace:'retain-on-failure',screenshot:'only-on-failure'}, expect: { timeout: 15000 }, workers: 1, timeout: 45000, outputDir: '.cache/e2e/results', reporter: 'list' });
