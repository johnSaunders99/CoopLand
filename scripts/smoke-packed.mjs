// CI only: node scripts/smoke-packed.mjs <packed executable> <scratch folder>
// Opens the packed app with an isolated data folder and no fake providers, checks it is the packaged release and
// that the first window works, then closes it. Probes run `--version` only; no agent is started.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { _electron: electron } = require('@playwright/test');
const pkg = require('../package.json');
const [exe, scratch] = process.argv.slice(2).map(p => path.resolve(p));
const data = path.join(scratch, 'data'),
    shots = path.join(scratch, 'shots');
for (const d of [data, shots]) fs.mkdirSync(d, { recursive: true });
const check = (ok, message) => {
    if (!ok) throw new Error(message);
};
const env = { ...process.env, COOPLAND_DATA: data };
for (const k of Object.keys(env))
    if (/^(COOPLAND_(?!DATA$)|ELECTRON_RUN_AS_NODE$|ELECTRON_RENDERER_URL$)/.test(k)) delete env[k];
const errors = [];
const t0 = Date.now();
const app = await electron.launch({ executablePath: exe, args: [], env, cwd: path.dirname(exe) });
try {
    const page = await app.firstWindow();
    page.on('console', m => {
        if (m.type() === 'error') errors.push(m.text());
    });
    await page.locator('.brand').waitFor({ timeout: 60000 });
    const ms = Date.now() - t0;
    const main = await app.evaluate(({ app }) => ({
        name: app.getName(),
        version: app.getVersion(),
        packaged: app.isPackaged,
        userData: app.getPath('userData'),
        platform: process.platform,
        arch: process.arch,
        electron: process.versions.electron,
    }));
    check(
        main.packaged && main.name === 'CoopLand' && main.version === pkg.version,
        `Not the packaged release: ${JSON.stringify(main)}`,
    );
    check(
        fs.realpathSync(main.userData) === fs.realpathSync(data),
        `Data folder not isolated: ${main.userData}`,
    );
    await page.waitForTimeout(6000);
    const scan = await page
        .locator('[data-testid^="agent-"]')
        .evaluateAll(a => a.map(x => x.dataset.testid + '=' + (x.getAttribute('data-state') ?? '')));
    await page.screenshot({ path: path.join(shots, 'welcome.png') });
    check(
        fs.existsSync(path.join(data, 'settings.json')) && fs.existsSync(path.join(data, 'state.json')),
        'Settings were not written',
    );
    check(!errors.length, `Console errors: ${errors.join(' | ')}`);
    const display = await app.evaluate(({ screen, BrowserWindow }) => {
        const d = screen.getPrimaryDisplay(),
            w = BrowserWindow.getAllWindows().find(w => !w.webContents.getURL().endsWith('#float'));
        return `screen ${d.size.width}x${d.size.height}, work area ${d.workArea.width}x${d.workArea.height} @${d.scaleFactor}x, window content ${w?.getContentSize().join('x')}`;
    });
    console.log(
        `::notice title=smoke ${main.platform}-${main.arch}::window ${ms} ms, Electron ${main.electron}, ${display}, ${scan.length} agents scanned: ${scan.join(', ')}`,
    );
} finally {
    await app.close();
}
