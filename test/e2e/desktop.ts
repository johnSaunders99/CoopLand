import { defaults } from '../../src/main/store';
import { pickLanguage } from '../../src/shared/i18n/system';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
    test as baseTest,
    expect,
    _electron as electron,
    type ElectronApplication,
    type Page,
} from '@playwright/test';

export async function enterIsland(p: Page, tile: import('@playwright/test').Locator) {
    await expect(p.getByTestId('archipelago')).toHaveAttribute('data-ready', 'true');
    await expect(tile).toBeVisible();
    await tile.focus();
    await expect(tile).toBeFocused();
    await tile.press('Enter');
}
export const base = path.resolve('.cache/e2e'),
    screens = path.join(base, 'screens');
fs.mkdirSync(screens, { recursive: true });
interface Desktop {
    open(
        root: string,
        scenario: string,
        resize?: boolean,
        clock?: { minuteMs?: number; unfocused?: boolean; language?: string; firstRun?: boolean },
    ): Promise<Page>;
    crash(): Promise<void>;
    application(): ElectronApplication;
    close(): Promise<void>;
}

// Test-scoped teardown also runs when a test times out, before the Electron window is closed.
export const test = baseTest.extend<{ desktop: Desktop }>({
    desktop: async ({}, use, info) => {
        const roots = new Set<string>();
        let app: ElectronApplication | undefined,
            page: Page | undefined,
            tracing = false,
            dataRoot = '';
        async function finish(failed: boolean) {
            if (!app) return;
            const active = app;
            try {
                if (failed && page && !page.isClosed()) {
                    try {
                        await page.screenshot({ path: info.outputPath('failure.png'), timeout: 5000 });
                    } catch (e) {
                        console.warn('無法擷取失敗畫面：', String(e));
                    }
                }
                if (tracing) {
                    // Keep this separate from Playwright's runner-level trace.zip.
                    await active
                        .context()
                        .tracing.stop(failed ? { path: info.outputPath('electron-trace.zip') } : {});
                }
            } finally {
                app = undefined;
                page = undefined;
                tracing = false;
                await active.close();
            }
        }
        async function open(
            root: string,
            scenario: string,
            resize = false,
            clock: { minuteMs?: number; unfocused?: boolean; language?: string; firstRun?: boolean } = {},
        ) {
            if (app) throw Error('請先關閉前一個測試視窗');
            // Director fix 2026-12-07: m5.spec.ts keeps its git fixtures under .cache/test.
            if (
                ![base, path.resolve('.cache/test')].includes(path.dirname(path.resolve(root))) ||
                path.resolve(root) === screens
            )
                throw Error('Unsafe test root');
            roots.add(root);
            dataRoot = root;
            const cwd = path.join(root, 'project'),
                extra = path.join(root, 'extra');
            fs.mkdirSync(cwd, { recursive: true });
            fs.mkdirSync(extra, { recursive: true });
            const cfg = path.join(root, 'settings.json');
            if (!clock.firstRun && !fs.existsSync(cfg))
                fs.writeFileSync(
                    cfg,
                    JSON.stringify({
                        ...defaults(pickLanguage((clock.language ?? 'zh-TW').split(','))),
                        onboarded: true,
                        mode: 'agent',
                    }),
                );
            const env = {
                ...process.env,
                COOPLAND_LANG: clock.language ?? 'zh-TW',
                COOPLAND_DATA: root,
                COOPLAND_TEST_PROJECT: cwd,
                // The folder the system dialog would return when a test adds an extra folder.
                COOPLAND_TEST_EXTRA: extra,
                COOPLAND_FAKE: '1',
                COOPLAND_SCENARIO: scenario,
                CODEX_HOME: path.join(root, 'codex'),
                CLAUDE_CONFIG_DIR: path.join(root, 'claude'),
            } as Record<string, string>;
            if (clock.minuteMs) env.COOPLAND_MINUTE_MS = String(clock.minuteMs);
            if (clock.unfocused) env.COOPLAND_NOTIFY_UNFOCUSED = '1';
            delete env.ELECTRON_RUN_AS_NODE;
            delete env.ELECTRON_RENDERER_URL;
            app = await electron.launch({ args: [path.resolve('.')], env });
            page = await app.firstWindow();
            await app.context().tracing.start({ screenshots: true, snapshots: true });
            tracing = true;
            // Director fix 2026-12-06: resize only after the window exists (was racing app start).
            if (resize)
                await app.evaluate(({ BrowserWindow }) =>
                    BrowserWindow.getAllWindows()[0].setContentSize(1280, 800),
                );
            await expect(page.locator('.brand')).toBeVisible({ timeout: 20000 });
            return page;
        }
        try {
            await use({
                open,
                crash: async () => {
                    if (!app) throw Error('No active application');
                    const killed = app;
                    const closed = killed.waitForEvent('close'); // Director fix 2026-12-07: kill() on the Playwright child only ended a wrapper on Windows and left Electron running.
                    // Hard-kill the real Electron main process and its children, as a crash would.
                    const pid = await killed.evaluate(() => process.pid);
                    if (process.platform === 'win32')
                        execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
                    else process.kill(pid, 'SIGKILL');
                    await closed;
                    for (let i = 0; i < 50; i++) {
                        try {
                            process.kill(pid, 0);
                            await new Promise(r => setTimeout(r, 200));
                        } catch {
                            break;
                        }
                    }
                    app = undefined;
                    page = undefined;
                    tracing = false;
                    // Director fix 2026-12-07: wait until the killed instance releases the single-instance lock in its data folder.
                    const lock = path.join(dataRoot, 'lockfile');
                    for (let i = 0; i < 50 && fs.existsSync(lock); i++) {
                        try {
                            fs.closeSync(fs.openSync(lock, 'r+'));
                            break;
                        } catch {
                            await new Promise(r => setTimeout(r, 200));
                        }
                    }
                },
                application: () => {
                    if (!app) throw Error('視窗尚未開啟');
                    return app;
                },
                close: () => finish(false),
            });
        } finally {
            await finish(info.status !== info.expectedStatus);
            if (info.status === 'passed')
                for (const dir of roots) {
                    try {
                        fs.rmSync(dir, { recursive: true, force: true });
                    } catch {
                        /* Best effort after Windows releases handles. */
                    }
                }
        }
    },
});
export type { Desktop };
