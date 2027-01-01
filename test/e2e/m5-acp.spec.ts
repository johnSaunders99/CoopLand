import { expectAgyMeter } from './quota-view';
import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { test, base, screens, type Desktop } from './desktop';
async function setup(d: Desktop, mode = 'plain') {
    const root = fs.mkdtempSync(path.join(base, 'm5-acp-')),
        p = await d.open(root, mode, true);
    await p.locator('.prefs').click();
    await p.getByRole('button', { name: /新增島/ }).click();
    await p.getByTestId('agent-antigravity').locator('.agent-add').click();
    await expect(p.getByText(/用你在 agy 登入的帳號/)).toBeVisible();
    await p.getByRole('button', { name: '偵測執行檔與版本' }).click();
    await expect(p.getByRole('status')).toContainText('fixture 1.0');
    if (mode === 'plain') await p.screenshot({ path: path.join(screens, 'm5-acp-settings.png') });
    await p.getByTestId('settings-tab-data').click();
    await p.getByLabel('建立回合檢查點').uncheck();
    await p.getByRole('button', { name: '儲存設定' }).click();
    await p.locator('.addProject').click();
    await p.getByLabel('島', { exact: true }).selectOption({ label: 'Antigravity' });
    await p.getByRole('button', { name: '新對話', exact: true }).click();
    return { p, root };
}
async function send(p: Page, mode: string) {
    await p.getByLabel('訊息', { exact: true }).fill(`[[fake:${mode}]]`);
    await p.getByRole('button', { name: '送出 ↑' }).click();
}
test('ACP 設定、模型選項、估算換正式用量、獨立上下文與方案', async ({ desktop }) => {
    const { p } = await setup(desktop);
    await p.getByRole('button', { name: '選項', exact: true }).click();
    await expect(p.getByLabel('模式', { exact: true })).toBeVisible();
    await expect(p.getByLabel('權限', { exact: true })).toHaveCount(0);
    await p.getByTestId('effort-picker').selectOption('low');
    await send(p, 'plain');
    await p.getByTestId('usage-chip').click();
    await expect(p.locator('.popover .meter .grid')).toContainText('≈');
    await expect(p.locator('.receipt').last()).toContainText('11,910 token');
    await expect(p.locator('.conversation')).toContainText('coopland-m5');
    await expect(p.locator('.popover')).toContainText(/上下文.*1,048,576/);
    await p.keyboard.press('Escape');
    await p.evaluate(async () => {
        const island = (await window.coop.snapshot()).settings.islands.find(i => i.preset === 'antigravity')!;
        await window.coop.quota(island.id, 'refresh');
    });
    const quota = p.locator('.quota-nav button').filter({ hasText: 'Antigravity' });
    await expect(quota).not.toContainText('Gemini Models');
    await quota.click();
    const detail = p.locator('dialog.quota-popover');
    await expect(detail).toContainText('Google AI Pro');
    await expectAgyMeter(p, 'Antigravity', detail);
    await p.keyboard.press('Escape');
    await expect(p.locator('[data-testid="model-picker"] option[value="gemini-4-neon"]')).toHaveCount(1);
    await p.screenshot({ path: path.join(screens, 'm5-acp-thread.png') });
});
test('ACP 收件匣只顯示允許與拒絕', async ({ desktop }) => {
    const { p } = await setup(desktop, 'approval');
    await send(p, 'approval');
    await p.locator('.inboxlink').click();
    const row = p.locator('.inboxrow[data-kind="approval"][data-state="open"]');
    await expect(row.getByRole('button', { name: '拒絕', exact: true })).toBeVisible();
    await expect(row.getByRole('button', { name: '本串都允許' })).toHaveCount(0);
    await p.screenshot({ path: path.join(screens, 'm5-acp-approval.png') });
    await row.getByRole('button', { name: '允許', exact: true }).click();
    await expect(p.locator('.inboxrow[data-kind="done"]')).toBeVisible();
});
test('ACP 等批准時停止並自動結案', async ({ desktop }) => {
    const { p } = await setup(desktop, 'cancel-pending');
    await send(p, 'cancel-pending');
    await expect(p.locator('.conversation').getByRole('button', { name: '允許', exact: true })).toBeVisible();
    await p.locator('.stop').click();
    await expect(p.locator('.receipt').last()).toContainText('已停止');
    await p.locator('.inboxlink').click();
    await expect(p.locator('.inboxrow[data-kind="approval"][data-state="closed"]')).toHaveCount(1);
});
test('ACP 重開後在原串接回並重新套用 low', async ({ desktop }) => {
    const { p, root } = await setup(desktop, 'resume');
    await p.getByRole('button', { name: '選項', exact: true }).click();
    await p.getByTestId('effort-picker').selectOption('low');
    await send(p, 'resume');
    await expect(p.locator('.receipt')).toContainText('完成');
    const thread = await p.evaluate(async () => (await window.coop.snapshot()).state.threads.at(-1)!.id);
    await desktop.close();
    const q = await desktop.open(root, 'resume', true);
    await q
        .getByRole('button', { name: /\[\[fake:resume\]\]/ })
        .first()
        .click();
    await send(q, 'plain');
    await expect(q.locator('.receipt').nth(1)).toContainText('完成');
    const list = fs
        .readFileSync(path.join(root, 'raw', thread + '.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map(l => JSON.parse(l).msg);
    const start = list.findIndex(m => m.method === 'session/resume');
    expect(start).toBeGreaterThan(-1);
    expect(list.slice(start).find(m => m.method === 'session/set_config_option')?.params).toMatchObject({
        configId: 'thought_level',
        value: 'low',
    });
});
test('ACP 尚未登入顯示終端機提示', async ({ desktop }) => {
    const { p } = await setup(desktop, 'auth');
    await send(p, 'auth');
    await expect(p.locator('.conversation')).toContainText(
        'Antigravity 還沒登入：在終端機執行 agy，登入一次後再試',
    );
});
test('ACP 與 Codex 兩份分工各自完成並顯示 token', async ({ desktop }) => {
    const { p } = await setup(desktop, 'task');
    await p.evaluate(async () => {
        const api = window.coop,
            s = await api.snapshot(),
            project = s.state.projects[0].id,
            id = (await api.task({ op: 'create', project, title: '雙島並行', goal: '驗證看板' })) as string;
        await api.task({
            op: 'draft',
            task: id,
            assignments: (['acp', 'codex'] as const).map((provider, j) => ({
                key: j ? 'B' : 'A',
                title: provider,
                island: s.settings.islands.find(i => i.provider === provider)!.id,
                brief: j ? '[[fake:slow]]' : '[[fake:plain]]',
                writeScope: [],
                deliverables: [],
                dependsOn: [],
                effort: 'low',
                permission: 'ask',
                gate: 'auto',
            })),
        });
        await api.task({ op: 'approve', task: id });
    });
    await p.getByRole('button', { name: /● 雙島並行/ }).click();
    await p.getByTestId('board-more').click();
    await p.getByTestId('ended-toggle').click();
    for (const key of ['A', 'B']) {
        const card = p.locator(`.workcard[data-key="${key}"]`);
        await expect(card.locator('.work-status')).toContainText('完成');
        await expect(card.locator('.usage-lines')).toContainText(/累計 [\d,]+ token/);
    }
});
