import { islandPng } from '../../src/main/island-png';
import fs from 'node:fs';
import path from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import { base, screens, test, type Desktop } from './desktop';
const notices = (
    root: string,
): {
    keys: string[];
}[] => {
    const f = path.join(root, 'notifications.jsonl');
    return fs.existsSync(f)
        ? fs
              .readFileSync(f, 'utf8')
              .trim()
              .split('\n')
              .filter(Boolean)
              .map(l => JSON.parse(l))
        : [];
};
const row = (p: Page, k: string, state = 'open') =>
    p.locator(`.inboxrow[data-kind="${k}"][data-state="${state}"]`);
async function launch(d: Desktop, mode: string, provider = 'codex') {
    const root = fs.mkdtempSync(path.join(base, 'm3-')),
        p = await d.open(root, mode, true, { minuteMs: 600, unfocused: true });
    await p.locator('.addProject').click();
    await p
        .getByLabel('島', { exact: true })
        .selectOption({ label: provider === 'claude' ? 'Claude 島' : 'Codex 島' });
    await p.getByRole('button', { name: '新對話', exact: true }).click();
    await send(p);
    return { p, root };
}
async function send(p: Page, text = '測試回合') {
    await p.getByLabel('訊息', { exact: true }).fill(text);
    await p.getByRole('button', { name: '送出 ↑' }).click();
}
async function inbox(p: Page) {
    await p.locator('.inboxlink').click();
    await expect(p.locator('.inboxpage')).toBeVisible();
}
async function notifiedOnce(root: string, kind: string) {
    const keys = () =>
        notices(root)
            .flatMap(n => n.keys)
            .filter(k => k.startsWith(kind + ':'));
    await expect.poll(keys).toHaveLength(1);
    await new Promise(resolve => setTimeout(resolve, 700));
    expect(keys()).toHaveLength(1);
}
test('安靜 → 卡住；只通知一次，繼續等不會自行停止', async ({ desktop }) => {
    const { p, root } = await launch(desktop, 'silent');
    await expect(p.locator('.status')).toContainText('思考中（安靜');
    await expect(p.locator('.status')).toContainText('可能卡住');
    await inbox(p);
    await expect(row(p, 'stuck')).toHaveCount(1);
    await notifiedOnce(root, 'stuck');
    await row(p, 'stuck').getByText('繼續等').click();
    await expect(row(p, 'stuck', 'closed')).toHaveCount(1);
    await p.locator('.thread').click();
    await p.getByRole('button', { name: '■ 停止' }).click();
    await expect(p.locator('.status')).toHaveText('已停止');
});
test('三次相同失敗：繞圈僅一則', async ({ desktop }) => {
    const { p, root } = await launch(desktop, 'repeat');
    await expect(p.locator('.status')).toContainText('npm test 同樣失敗 3 次');
    await inbox(p);
    await expect(row(p, 'loop')).toHaveCount(1);
    await notifiedOnce(root, 'loop');
    await row(p, 'loop').getByRole('button', { name: '停止', exact: true }).click();
    await expect(row(p, 'loop', 'closed')).toHaveCount(1);
});
test('收件匣批准，完成項目切回對話才結案', async ({ desktop }) => {
    const { p } = await launch(desktop, 'approval');
    await inbox(p);
    await row(p, 'approval').getByRole('button', { name: '允許', exact: true }).click();
    await expect(row(p, 'approval', 'closed')).toHaveCount(1);
    await p.getByTestId('inbox-history').locator(':scope > summary').click();
    await row(p, 'done').getByText('開啟對話').click();
    await expect(p.locator('.receipt')).toContainText('完成');
    await inbox(p);
    await expect(row(p, 'done', 'closed')).toHaveCount(1);
});
test('連續三回合留一張待看的完成卡，開啟後仍能看到三個回合', async ({ desktop }) => {
    const { p } = await launch(desktop, 'plain');
    const receipts = p.locator('.conversation .receipt');
    await expect(receipts).toHaveCount(1);
    for (const n of [2, 3]) {
        await send(p, '測試回合 ' + n);
        await expect(receipts).toHaveCount(n);
    }
    await inbox(p);
    await expect(row(p, 'done')).toHaveCount(1);
    await expect(row(p, 'done', 'closed')).toHaveCount(2);
    await p.getByTestId('inbox-history').locator(':scope > summary').click();
    await row(p, 'done').getByText('開啟對話').click();
    await expect(receipts).toHaveCount(3);
});
test('對話與收件匣共用提問，選 Red 後最後回覆是 Red', async ({ desktop }) => {
    const { p } = await launch(desktop, 'ask', 'claude');
    const selectRed = async (card: Locator) => {
        const red = card.getByRole('button', { name: 'Red', exact: true });
        await red.click();
        await expect(red).toHaveAttribute('aria-pressed', 'true');
        await expect(red).toContainText('✓');
        for (const pointerTarget of [card.locator('legend'), red]) {
            await pointerTarget.hover();
            // The selected option uses the theme's accent and its "on" colour, whatever the theme.
            const [accent, on] = await p.evaluate(() =>
                ['--accent', '--on'].map(v => {
                    const probe = document.createElement('div');
                    probe.style.color = 'var(' + v + ')';
                    document.body.append(probe);
                    const c = getComputedStyle(probe).color;
                    probe.remove();
                    return c;
                }),
            );
            await expect(red).toHaveCSS('background-color', accent);
            await expect(red).toHaveCSS('color', on);
        }
    };
    await selectRed(p.locator('.conversation .questions'));
    await inbox(p);
    const q = row(p, 'question');
    await expect(q.getByRole('button', { name: '送出', exact: true })).toBeDisabled();
    await expect(q.locator(':scope > p')).toHaveText('Color');
    const actions = q
        .locator('.actions')
        .filter({ has: p.getByRole('button', { name: '送出', exact: true }) });
    await expect(actions.getByRole('button')).toHaveText(['送出', '略過', '開啟對話']);
    await selectRed(q);
    await p.screenshot({ path: path.join(screens, 'm3-question.png') });
    await q.getByRole('button', { name: '送出', exact: true }).click();
    await expect(row(p, 'question', 'closed')).toHaveCount(1);
    await p.locator('.thread').click();
    await expect(p.locator('.assistant p').last()).toHaveText('Red');
});
test('重開：未處理批准已失效，沒有第二次通知', async ({ desktop }) => {
    const { p, root } = await launch(desktop, 'approval');
    await inbox(p);
    await notifiedOnce(root, 'approval');
    const count = notices(root).length;
    await desktop.close();
    const reopened = await desktop.open(root, 'plain', false, { unfocused: true });
    await inbox(reopened);
    await reopened.getByText('已處理', { exact: true }).click();
    await expect(row(reopened, 'approval', 'expired')).toContainText('這項請求已失效');
    await reopened.waitForTimeout(2200);
    expect(notices(root)).toHaveLength(count);
});
test('關窗保留回合、系統匣、勿擾及隔離捷徑', async ({ desktop }) => {
    const { p, root } = await launch(desktop, 'approval');
    await expect(p.locator('.approval')).toBeVisible();
    const app = desktop.application();
    for (const size of [16, 32] as const) {
        const bytes = islandPng(size, true).toString('base64');
        expect(
            await app.evaluate(
                ({ nativeImage }, b) => nativeImage.createFromBuffer(Buffer.from(b, 'base64')).getSize(),
                bytes,
            ),
        ).toEqual({ width: size, height: size });
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(
        false,
    );
    const tray = await app.evaluate(() => (globalThis as any).coopTest());
    expect(tray.labels).toContain('需要你（1）');
    expect(tray.tooltip).toContain('1 個回合進行中');
    await notifiedOnce(root, 'approval');
    expect(notices(root).filter(n => !n.keys.length)).toHaveLength(1);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show());
    await p.locator('.prefs').click();
    await p.getByTestId('settings-tab-notify').click();
    // Only Windows needs a Start menu shortcut before it shows notifications.
    if (process.platform === 'win32') await p.getByRole('button', { name: '建立開始功能表捷徑' }).click();
    await expect(p.getByText('已可顯示系統通知')).toBeVisible();
    const file = path.join(root, 'start-menu', '碼嶼 CoopLand.lnk');
    if (process.platform === 'win32')
        expect(await app.evaluate(({ shell }, f) => shell.readShortcutLink(f).appUserModelId, file)).toBe(
            'CoopLand',
        );
    else expect(fs.existsSync(file)).toBe(false);
    await p.getByLabel('勿擾', { exact: true }).check();
    await p.getByRole('button', { name: '儲存設定' }).click();
    await inbox(p);
    const before = notices(root).length;
    await row(p, 'approval').getByRole('button', { name: '允許', exact: true }).click();
    await expect(row(p, 'done')).toHaveCount(1);
    await expect(row(p, 'done')).toBeHidden();
    await p.getByTestId('inbox-history').locator(':scope > summary').click();
    await expect(row(p, 'done')).toBeVisible();
    await p.waitForTimeout(2200);
    expect(notices(root)).toHaveLength(before);
    await p.screenshot({ path: path.join(screens, 'm3-inbox.png') });
});
