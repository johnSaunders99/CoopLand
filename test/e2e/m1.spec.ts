import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { test, base, screens } from './desktop';
async function create(page: Page, provider: string) {
    await page.getByRole('button', { name: '新增專案', exact: false }).first().click();
    await page
        .getByLabel('島', { exact: true })
        .selectOption({ label: provider === 'codex' ? 'Codex 島' : 'Claude 島' });
    await page.getByRole('button', { name: '＋ 新對話', exact: true }).click();
}
async function send(page: Page) {
    await page.getByRole('textbox', { name: '訊息', exact: true }).fill('請執行測試');
    await page.getByRole('button', { name: '送出 ↑' }).click();
}
for (const provider of ['codex', 'claude'])
    for (const mode of ['plain', 'allow', 'deny', 'interrupt', 'crash', 'limit', 'reopen'])
        test(provider + ' / ' + mode, async ({ desktop }) => {
            const root = fs.mkdtempSync(path.join(base, 'm1-'));
            let page = await desktop.open(
                root,
                ['deny', 'allow'].includes(mode) ? 'approval' : mode === 'reopen' ? 'plain' : mode,
            );
            await create(page, provider);
            if (mode === 'plain') {
                const fonts = await page
                    .locator('h1')
                    .evaluate(el => [
                        getComputedStyle(el).fontFamily,
                        getComputedStyle(document.body).fontFamily,
                    ]);
                expect(fonts[0]).toBe(fonts[1]);
                expect(fonts[0]).toContain('Segoe UI Variable Text');
            }
            await send(page);
            if (['allow', 'deny'].includes(mode)) {
                await expect(page.getByText('需要你的批准', { exact: true })).toBeVisible();
                await page.screenshot({ path: path.join(screens, `${provider}-${mode}-request.png`) });
                await page
                    .getByRole('button', { name: mode === 'deny' ? '拒絕' : '允許', exact: true })
                    .click();
                await expect(
                    page.getByText(mode === 'deny' ? '已拒絕' : '已允許', { exact: true }),
                ).toBeVisible();
            }
            if (mode === 'interrupt') {
                await expect(page.locator('article.assistant')).toBeVisible();
                await page.getByRole('button', { name: '■ 停止' }).click();
            }
            if (mode === 'limit') await expect(page.locator('.status')).toHaveText('額度暫停：重置時間不明');
            else
                await expect(page.locator('.status')).toHaveText(
                    mode === 'interrupt' ? '已停止' : mode === 'crash' ? '出錯：異常結束' : '完成',
                );
            if (mode === 'interrupt') {
                const receipt = page.locator('.receipt'),
                    cells = page.locator('.popover .grid span');
                await page.getByTestId('usage-chip').click();
                if (provider === 'claude') {
                    await expect(cells.nth(1)).toHaveText('≈28,714');
                    await expect(cells.nth(3)).toHaveText(/^≈[\d,]+$/);
                    expect(Number((await cells.nth(3).innerText()).replace(/[≈,]/g, ''))).toBeGreaterThan(2);
                    await expect(receipt).toContainText('US$ 0.1819');
                } else {
                    // A stopped last turn carries 繼續 between its status and usage.
                    await expect(receipt).toHaveText('已停止 · 繼續 · CLI 未回報用量');
                    await expect(page.getByTestId('turn-continue')).toBeVisible();
                    await expect(page.getByText('本串累計不含 1 個未回報回合')).toBeVisible();
                    await expect(cells).toHaveText(Array(10).fill('—'));
                    await expect(page.getByText(/\b0 token/)).toHaveCount(0);
                }
            }
            if (['plain', 'reopen'].includes(mode))
                await expect(page.locator('article.assistant')).toContainText('pong');
            if (mode === 'reopen') {
                await desktop.close();
                page = await desktop.open(root, 'plain');
                // Type as soon as the reopened workspace appears, without waiting on history.
                await send(page);
                await expect(page.locator('article.assistant').first()).toContainText('pong');
                await expect(page.locator('.receipt')).toHaveCount(2);
                const raw = fs.readFileSync(
                    path.join(
                        root,
                        'raw',
                        (await page.evaluate(
                            async () => (await window.coop.snapshot()).state.threads[0].id,
                        )) + '.jsonl',
                    ),
                    'utf8',
                );
                if (provider === 'codex') expect(raw).toContain('thread/resume');
                else {
                    const inits = raw
                        .trim()
                        .split('\n')
                        .map(l => JSON.parse(l))
                        .filter(x => x.dir === 'in' && x.msg?.subtype === 'init');
                    const costs = raw
                        .trim()
                        .split('\n')
                        .map(l => JSON.parse(l))
                        .filter(x => x.dir === 'in' && x.msg.type === 'result')
                        .map(x => x.msg.total_cost_usd);
                    expect(costs).toHaveLength(2);
                    expect(costs[0]).toBeCloseTo(0.0832638, 9);
                    expect(costs[1]).toBeCloseTo(0.1633052, 9);
                    await expect(page.locator('.receipt').nth(1)).toContainText(
                        'US$ ' + Number((costs[1] - costs[0]).toFixed(4)),
                    );
                    expect(inits).toHaveLength(2);
                    expect(inits[1].msg.session_id).toBe(inits[0].msg.session_id);
                }
            }
            await page.screenshot({ path: path.join(screens, `${provider}-${mode}.png`) });
        });
test('草稿依對話串保留，成功送出只清除該串', async ({ desktop }) => {
    const root = fs.mkdtempSync(path.join(base, 'm1-'));
    const page = await desktop.open(root, 'plain');
    await create(page, 'claude');
    const input = page.getByRole('textbox', { name: '訊息', exact: true });
    const threads = page.locator('button.thread');
    await input.fill('第一串的草稿');
    await page.getByRole('button', { name: '＋ 新對話', exact: true }).click();
    await expect(input).toHaveValue('');
    await input.fill('第二串的草稿');
    await threads.nth(0).click();
    await expect(input).toHaveValue('第一串的草稿');
    await page.getByRole('button', { name: '送出 ↑' }).click();
    await expect(page.locator('.receipt')).toHaveCount(1);
    await expect(input).toHaveValue('');
    await threads.nth(1).click();
    await expect(input).toHaveValue('第二串的草稿');
});
test('關閉進行中的回合', async ({ desktop }) => {
    const root = fs.mkdtempSync(path.join(base, 'm1-'));
    let page = await desktop.open(root, 'silent');
    await create(page, 'codex');
    await send(page);
    await expect(page.getByRole('button', { name: '■ 停止' })).toBeVisible();
    await desktop.close();
    page = await desktop.open(root, 'plain');
    await expect(page.locator('.status')).toHaveText('中斷（App 關閉）');
    await page.screenshot({ path: path.join(screens, 'shutdown.png') });
});
