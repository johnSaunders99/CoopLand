import { defineConfig } from 'electron-vite';
import { version } from './package.json';
export default defineConfig({
    main: {
        build: {
            rollupOptions: {
                input: { index: 'src/main/index.ts', 'collab-bridge': 'src/main/collab-bridge.ts' },
            },
        },
    },
    preload: { build: { rollupOptions: { input: 'src/preload/index.ts' } } },
    renderer: {
        define: { 'import.meta.env.VITE_COOPLAND_BUILD': JSON.stringify(version) },
        root: 'src/renderer',
        cacheDir: '../../.cache/vite',
        build: { minify: 'esbuild', cssMinify: false, rollupOptions: { input: 'src/renderer/index.html' } },
    },
});
