import fs from 'node:fs';
import path from 'node:path';
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';

// Release check (Windows): a 1.3.0 data folder that 1.4 has used opens again in 1.3.0 once settings.json and
// state.json are restored from backup-1.3, as docs/release-1.4.0.md tells users. Skipped unless a copy of the 1.3.0
// Windows build is in .cache/rollback-1.3/app-1.3.0 with its simulation files added:
//   git archive v1.3.0 test/fakes test/fixtures/cli-samples | tar -x -C .cache/rollback-1.3/app-1.3.0/resources/app
// Simulation only: no real CLI runs.
const dir = path.resolve('.cache/rollback-1.3'),
    old = path.join(dir, 'app-1.3.0', 'CoopLand.exe'),
    root = path.join(dir, 'data'),
    project = path.join(root, 'project'),
    shots = path.join(dir, 'screens');
const one = 'rollback one from 1.3',
    two = 'rollback two from 1.4';
test.setTimeout(300000);

async function launch(version: '1.3' | '1.4') {
    const env = {
        ...process.env,
        COOPLAND_LANG: 'zh-TW',
        COOPLAND_DATA: root,
        COOPLAND_TEST_PROJECT: project,
        COOPLAND_FAKE: '1',
        COOPLAND_SCENARIO: 'plain',
        CODEX_HOME: path.join(root, 'codex'),
        CLAUDE_CONFIG_DIR: path.join(root, 'claude'),
    } as Record<string, string>;
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    const app =
        version === '1.4'
            ? await electron.launch({ args: [path.resolve('.')], env })
            : await electron.launch({ executablePath: old, args: [], env });
    const p = await app.firstWindow();
    current = p;
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 800));
    await expect(p.locator('.brand')).toBeVisible({ timeout: 30000 });
    return { app, p };
}
async function quit(app: ElectronApplication) {
    const pid = await app.evaluate(() => process.pid);
    await app.close();
    for (let i = 0; i < 50; i++) {
        try {
            process.kill(pid, 0);
            await new Promise(r => setTimeout(r, 200));
        } catch {
            break;
        }
    }
    const lock = path.join(root, 'lockfile');
    for (let i = 0; i < 50 && fs.existsSync(lock); i++) {
        try {
            fs.closeSync(fs.openSync(lock, 'r+'));
            break;
        } catch {
            await new Promise(r => setTimeout(r, 200));
        }
    }
}
let current: import('@playwright/test').Page | undefined;
test.afterEach(async ({}, info) => {
    if (info.status !== info.expectedStatus && current && !current.isClosed())
        await current.screenshot({ path: path.join(shots, 'failure.png') });
});
const read = (f: string) => fs.readFileSync(path.join(root, f));

test('data used by 1.4 opens again in 1.3.0 after restoring backup-1.3', async () => {
    test.skip(!fs.existsSync(old), 'needs a local copy of the 1.3.0 build');
    fs.rmSync(root, { recursive: true, force: true });
    for (const d of [root, project, shots]) fs.mkdirSync(d, { recursive: true });

    // 1.3.0 writes its own defaults on the first run. Then skip onboarding, as its e2e harness did.
    let { app, p } = await launch('1.3');
    await quit(app);
    const cfg = path.join(root, 'settings.json');
    expect(fs.existsSync(cfg)).toBe(true);
    fs.writeFileSync(
        cfg,
        JSON.stringify({ ...JSON.parse(fs.readFileSync(cfg, 'utf8')), onboarded: true, mode: 'agent' }),
    );

    // A conversation in 1.3.0.
    ({ app, p } = await launch('1.3'));
    await p.getByRole('button', { name: '新增專案', exact: false }).first().click();
    await p.getByLabel('島', { exact: true }).selectOption({ label: 'Codex 島' });
    await p.getByRole('button', { name: '＋ 新對話', exact: true }).click();
    await p.getByRole('textbox', { name: '訊息', exact: true }).fill(one);
    await p.getByRole('button', { name: '送出 ↑' }).click();
    await expect(p.locator('.status')).toHaveText('完成', { timeout: 60000 });
    await p.screenshot({ path: path.join(shots, '1-chat-in-1.3.0.png') });
    await quit(app);
    expect(fs.existsSync(path.join(root, 'backup-1.3'))).toBe(false);
    const settings = read('settings.json'),
        state = read('state.json');

    // 1.4 backs the two files up before writing, then the same conversation gets one more turn.
    ({ app, p } = await launch('1.4'));
    expect(read('backup-1.3/settings.json').equals(settings)).toBe(true);
    expect(read('backup-1.3/state.json').equals(state)).toBe(true);
    await p.locator('aside button.thread').first().click();
    await expect(p.getByText(one).first()).toBeVisible();
    await p.getByRole('textbox', { name: '訊息', exact: true }).fill(two);
    await p.getByRole('button', { name: '送出 ↑' }).click();
    await expect(p.locator('.status')).toHaveText('完成', { timeout: 60000 });
    await p.screenshot({ path: path.join(shots, '2-same-chat-in-1.4.png') });
    await quit(app);
    fs.writeFileSync(
        path.join(dir, 'files-after-1.4.txt'),
        fs.readdirSync(root, { recursive: true } as never).join('\n'),
    );

    // Roll back as the release notes say, then open 1.3.0.
    for (const f of ['settings.json', 'state.json'])
        fs.copyFileSync(path.join(root, 'backup-1.3', f), path.join(root, f));
    ({ app, p } = await launch('1.3'));
    const errors: string[] = [];
    p.on('pageerror', e => errors.push(String(e)));
    await p.locator('aside button.thread').first().click();
    await expect(p.getByText(one).first()).toBeVisible();
    await expect
        .soft(p.getByText(two).first(), 'the turn added by 1.4 is readable in 1.3.0')
        .toBeVisible({ timeout: 10000 });
    await expect.soft(p.locator('.alert'), '1.3.0 shows no error').toHaveCount(0);
    await p.screenshot({ path: path.join(shots, '3-after-rollback-in-1.3.0.png') });
    // 1.3.0 can still chat in the restored conversation.
    await p.getByRole('textbox', { name: '訊息', exact: true }).fill('after rollback');
    await p.getByRole('button', { name: '送出 ↑' }).click();
    await expect.soft(p.locator('.status')).toHaveText('完成', { timeout: 60000 });
    await p.screenshot({ path: path.join(shots, '4-chat-after-rollback.png') });
    await quit(app);
    expect(errors).toEqual([]);

    // Upgrading again: the old backup stays as it is and the conversation still opens.
    const backup = read('backup-1.3/state.json');
    ({ app, p } = await launch('1.4'));
    expect(read('backup-1.3/state.json').equals(backup)).toBe(true);
    await p.locator('aside button.thread').first().click();
    await expect(p.getByText('after rollback').first()).toBeVisible();
    await p.screenshot({ path: path.join(shots, '5-upgrade-again-1.4.png') });
    await quit(app);
});
