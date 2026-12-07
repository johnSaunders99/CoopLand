import { defineConfig } from 'vitest/config';
export default defineConfig({ cacheDir: '.cache/vite', test: { include: ['test/unit/**/*.test.ts'], pool: 'forks', poolOptions: { forks: { singleFork: true } } } });
