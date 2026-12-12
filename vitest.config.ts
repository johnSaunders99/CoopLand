import { defineConfig } from 'vitest/config';
// 20 s per test: the default 5 s is too short for the fake CLI tests on slow CI machines (Mac Intel runners).
export default defineConfig({ cacheDir: '.cache/vite', test: { include: ['test/unit/**/*.test.ts'], pool: 'forks', poolOptions: { forks: { singleFork: true } }, testTimeout: 20000 } });
