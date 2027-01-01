import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { base, screens, test } from './desktop';
import { fixtureGit, seed } from '../fixtures/shadow';
import { manifest } from '../fixtures/git-manifest';
import { t, languages } from '../../src/shared/i18n';
const shot = (p: Page, name: string) =>
    p.screenshot({ path: path.join(screens, 'm7-flow-' + name + '.png') });
const root = () => fs.mkdtempSync(path.join(base, 'flow-'));
async function task(page: Page, title: string) {
    return page.evaluate(async title => {
        const api = window.coop,
            project = (await api.project())!,
            s = await api.snapshot(),
            island = s.settings.islands[0].id,
            co = s.settings.islands[1].id;
        const id = (await api.task({ op: 'create', title, goal: 'Check delivery', project, island: co }))!;
        await api.task({
            op: 'draft',
            task: id,
            assignments: [
                {
                    key: 'A',
                    title: 'Work',
                    brief: '[[fake:plain]]',
                    island,
                    gate: 'auto',
                    permission: 'ask',
                    effort: 'high',
                    writeScope: [],
                    deliverables: [],
                    dependsOn: [],
                },
            ],
        });
        await api.task({ op: 'approve', task: id });
        return id;
    }, title);
}
const delivery = (p: Page) =>
    p.evaluate(async () => {
        const s = await window.coop.snapshot(),
            rows = s.state.receipts ?? [],
            r = rows.at(-1),
            events = s.logs[r?.thread ?? ''] ?? [];
        return {
            rows,
            open: s.inbox.filter(i => i.kind === 'delivery' && i.state === 'open').length,
            users: events.filter(e => e.kind === 'message.done' && e.data.role === 'user').length,
            turns: events.filter(e => e.kind === 'turn.started').length,
        };
    });
test('report survives hard kill; only confirmed resend creates a second receipt', async ({ desktop }) => {
    test.setTimeout(90000);
    const dir = root(),
        title = 'Dispatch [[fake:hold-ack]]';
    let p = await desktop.open(dir, 'plain', true);
    await task(p, title);
    await expect.poll(async () => (await delivery(p)).rows[0]?.state).toBe('sending');
    await desktop.crash();
    p = await desktop.open(dir, 'plain', true);
    const before = await delivery(p);
    expect(before).toMatchObject({ open: 1, users: 1, turns: 1, rows: [{ state: 'uncertain' }] });
    await p.locator('.tasknav > div > button').filter({ hasText: title }).click();
    await p.getByTestId('board-more').click();
    await expect(p.locator('.delivery-label')).toHaveText('不確定是否送達');
    await shot(p, 'uncertain');
    await expect(p.locator('.version-stamp')).toHaveText('不是 git 專案');
    await p.waitForTimeout(3000);
    expect(await delivery(p)).toEqual(before);
    await p.locator('.inboxlink').click();
    const row = p.locator('.inboxrow[data-kind=delivery][data-state=open]');
    await shot(p, 'inbox');
    await row.getByRole('button', { name: '再送一次' }).click();
    const dialog = p.getByRole('dialog');
    await expect(dialog).toContainText('可能會收到兩次');
    await shot(p, 'confirm');
    await dialog.getByRole('button', { name: '取消' }).click();
    expect(await delivery(p)).toEqual(before);
    await row.getByRole('button', { name: '再送一次' }).click();
    await dialog.getByRole('button', { name: '再送一次' }).click();
    await expect
        .poll(() => delivery(p))
        .toMatchObject({
            open: 0,
            turns: 2,
            users: 2,
            rows: [{ state: 'resent' }, { resendOf: before.rows[0].id }],
        });
});
test('relay preserves the source link across hard kill and is not replayed', async ({ desktop }) => {
    const dir = root();
    let p = await desktop.open(dir, 'plain');
    const src = await p.evaluate(async () => {
        const a = window.coop,
            s = await a.snapshot(),
            id = await a.create((await a.project())!, s.settings.islands[0].id);
        await a.send(id, '[[fake:plain]]', { permission: 'ask', effort: '', model: '' });
        return id;
    });
    await expect
        .poll(() =>
            p.evaluate(
                async id => (await window.coop.snapshot()).logs[id]?.some(e => e.kind === 'turn.ended'),
                src,
            ),
        )
        .toBe(true);
    const dest = await p.evaluate(async id => {
        const a = window.coop,
            d = await a.relayDraft(id);
        return a.relay(id, d.island, d.text + '\n[[fake:hold-ack]]', d.options);
    }, src);
    await expect.poll(async () => (await delivery(p)).rows[0]?.state).toBe('sending');
    await desktop.crash();
    p = await desktop.open(dir, 'plain');
    expect(await delivery(p)).toMatchObject({
        open: 1,
        turns: 1,
        users: 1,
        rows: [{ kind: 'relay', state: 'uncertain', source: src, thread: dest }],
    });
    expect(
        await p.evaluate(
            async id => (await window.coop.snapshot()).state.threads.find(t => t.id === id)?.relayTo,
            src,
        ),
    ).toBe(dest);
    await p.waitForTimeout(3000);
    expect((await delivery(p)).turns).toBe(1);
});
test('work card and coordinator report share the read-only stamp in five languages', async ({ desktop }) => {
    test.setTimeout(90000);
    const dir = fs.mkdtempSync(path.resolve('.cache/test/flow-ui-')),
        cwd = path.join(dir, 'project');
    seed(cwd, false);
    fs.appendFileSync(path.join(cwd, 'README.md'), 'change');
    const commit = fixtureGit(cwd, 'rev-parse', 'HEAD').toString().trim().slice(0, 12),
        before = manifest(path.join(cwd, '.git')),
        p = await desktop.open(dir, 'plain', true);
    const title = 'Flow QA';
    await task(p, title);
    await p.locator('.tasknav > div > button').filter({ hasText: title }).click();
    await p.getByTestId('board-more').click();
    const card = p.locator('.version-stamp');
    await expect(card).toContainText(commit);
    await expect(card).toContainText('1 個未提交改動');
    await expect(p.locator('.delivery-label')).toHaveText('已送達');
    expect(
        await p.evaluate(async () => {
            const s = await window.coop.snapshot(),
                r = s.state.receipts![0];
            return s.logs[r.thread].find(e => e.kind === 'message.done' && e.data.role === 'user')?.data.text;
        }),
    ).toContain(commit);
    expect(manifest(path.join(cwd, '.git'))).toEqual(before);
    await card.scrollIntoViewIfNeeded();
    await shot(p, 'stamp');
    await desktop.application().evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        win.setContentSize(1440, 1100);
        win.webContents.setZoomFactor(0.8);
    });
    await p.locator('.taskpage').evaluate(el => (el.scrollTop = 0));
    for (const lang of languages) {
        await p.evaluate(async language => {
            const a = window.coop,
                s = await a.snapshot();
            await a.settings({ ...s.settings, language });
        }, lang);
        await expect(p.locator('.delivery-label')).toHaveText(t(lang, 'flow.accepted'));
        await expect(card).toContainText(commit);
        await expect(card).toBeInViewport();
        await expect(p.locator('.delivery-label')).toBeInViewport();
        await shot(p, 'task-' + lang);
    }
});
async function chat(p: Page, provider: 'Claude' | 'Codex', message: string) {
    await p.getByRole('button', { name: '新增專案', exact: false }).first().click();
    await p.getByLabel('島', { exact: true }).selectOption({ label: provider + ' 島' });
    await p.getByRole('button', { name: '新對話', exact: true }).click();
    await p.getByRole('textbox', { name: '訊息', exact: true }).fill(message);
    await p.getByRole('button', { name: '送出 ↑' }).click();
}
test('recorded Claude edit is visible before permission and in tool history; reveal tool and checkpoint paths', async ({
    desktop,
}) => {
    test.setTimeout(90000);
    const dir = root(),
        p = await desktop.open(dir, 'plain', true),
        file = path.join(dir, 'project', 'notes.txt');
    await chat(p, 'Claude', '[[fake:preview]]');
    const allow = p.getByRole('button', { name: '允許', exact: true });
    await allow.click();
    const approval = p.locator('.approval').filter({ has: allow });
    await expect(approval.locator('.change-preview')).toBeHidden();
    await approval.locator('.approval-preview > summary').click();
    await expect(approval.locator('.change-preview')).toContainText('-alpha');
    await expect(approval.locator('.change-preview')).toContainText('+beta');
    await shot(p, 'approval-preview');
    await allow.click();
    await p.getByTestId('activity-log').last().locator(':scope > summary').click();
    const tool = p.locator('details.tool').filter({ hasText: '-alpha' });
    await tool.locator('summary').first().click();
    await expect(tool.locator('.change-preview')).toContainText('+beta');
    const revealed = () =>
        desktop.application().evaluate(() => (globalThis as any).coopTest().revealed as string[]);
    await tool.locator('.reveal-file').first().click();
    await expect.poll(revealed).toEqual([file]);
    await p.locator('.cp').last().scrollIntoViewIfNeeded();
    await p.locator('.cp-summary:enabled').last().click();
    await p.locator('.cp-file').filter({ hasText: 'notes.txt' }).locator('.reveal-file').click();
    await expect.poll(revealed).toEqual([file, file]);
});
test('Codex fileChange preview and out-of-project reveal rejection', async ({ desktop }) => {
    const p = await desktop.open(root(), 'plain');
    await chat(p, 'Codex', '[[fake:preview-external]]');
    await p.getByTestId('activity-log').last().locator(':scope > summary').click();
    const tool = p.locator('details.tool').filter({ hasText: '-alpha' });
    await tool.locator('summary').first().click();
    await expect(tool.locator('.change-preview')).toContainText('+beta');
    await tool.locator('.reveal-file').first().click();
    await expect(tool.getByRole('status')).toHaveText(t('zh-TW', 'flow.outside'));
    expect(await desktop.application().evaluate(() => (globalThis as any).coopTest().revealed)).toEqual([]);
});
