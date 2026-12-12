// Point at a locally installed Chromium browser. Never downloads a browser.
import path from 'node:path';
import fs from 'node:fs';
import { build } from 'vite';
import { chromium } from 'playwright';
const rooms = process.argv.includes('--rooms');
const root = process.cwd(),
    out = path.resolve(rooms ? '.cache/build-rooms/bench' : '.cache/build-m6-islands/bench');
fs.mkdirSync(out, { recursive: true });
for (const k of ['TMP', 'TEMP', 'TMPDIR']) process.env[k] = out;
const result = await build({
    root,
    configFile: false,
    cacheDir: path.join(out, 'vite'),
    logLevel: 'warn',
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
        write: false,
        rollupOptions: { output: { inlineDynamicImports: true } },
        lib: {
            entry: path.resolve(rooms ? 'test/bench/rooms.tsx' : 'test/bench/islands.tsx'),
            name: 'IslandBench',
            formats: ['iife'],
        },
    },
});
const files = (Array.isArray(result) ? result[0] : result).output;
const context = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(out, 'profile-')), {
    executablePath: process.argv[2],
    headless: true,
    viewport: { width: 1770, height: 1100 },
    deviceScaleFactor: 1,
    offline: true,
    timeout: 20000,
    args: ['--disable-background-networking', '--disable-component-update', '--no-first-run'],
});
try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.bringToFront();
    page.on('pageerror', e => console.error(e.message));
    await page.setContent('<main id="root" style="height:100vh"></main>');
    for (const f of files)
        if (f.type === 'asset' && f.fileName.endsWith('.css'))
            await page.addStyleTag({ content: String(f.source) });
    await page.addScriptTag({ content: files.find(f => f.type === 'chunk').code });
    await page.waitForFunction(() => document.body.dataset.result, null, { timeout: 25000 });
    const result = await page.evaluate(() => JSON.parse(document.body.dataset.result));
    console.log(JSON.stringify(result));
    await page.screenshot({ path: path.join(out, rooms ? 'room-full.png' : 'ten-idle.png') });
    if (!rooms) {
        const destination = path.join(out, 'states');
        fs.mkdirSync(destination, { recursive: true });
        await page.setViewportSize({ width: 1024, height: 740 });
        for (const name of await page.evaluate(() => window.islandSamples)) {
            await page.evaluate(name => window.paintSample(name), name);
            await page.locator('[data-testid="island-sample-0"]').focus();
            await page.evaluate(
                () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))),
            );
            await page.screenshot({ path: path.join(destination, name + '.png') });
        }
        console.log('State renders: ' + fs.readdirSync(destination).length);
    }
} finally {
    await context.close();
}
