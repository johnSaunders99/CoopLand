import { expectAgyMeter } from './quota-view';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import { test, base, screens } from './desktop';
import { t } from '../../src/shared/i18n';
const root = () => fs.mkdtempSync(path.join(base, 'polish-'));
const finish = (p: Page, id: string, n = 1) =>
    expect
        .poll(() =>
            p.evaluate(
                async ({ id, n }) => {
                    const r = (await window.coop.snapshot()).logs[id] ?? [];
                    return (
                        r.filter(e => e.kind === 'turn.ended' && e.data.status === 'completed').length === n
                    );
                },
                { id, n },
            ),
        )
        .toBe(true);
async function addAgy(p: Page) {
    return p.evaluate(async () => {
        const cfg = (await window.coop.snapshot()).settings,
            id = crypto.randomUUID();
        cfg.islands.push({
            ...cfg.islands[0],
            id,
            name: 'Antigravity',
            provider: 'acp',
            preset: 'antigravity',
            args: ['acp'],
        });
        await window.coop.settings(cfg);
        return id;
    });
}
for (const lang of ['zh-TW', 'de'] as const)
    test('chat navigation, management and quota · ' + lang, async ({ desktop }) => {
        const dir = root(),
            p = await desktop.open(dir, 'plain', true, { language: lang });
        const text = (key: string) => t(lang, key);
        await expect(p.locator('.archive-list')).toHaveCount(0);
        await p.locator('main .primary').click();
        await p.evaluate(async () => {
            const s = (await window.coop.snapshot()).settings;
            s.checkpoints.enabled = false;
            await window.coop.settings(s);
        });
        await p.getByTestId('sidebar-add').click();
        await p.getByTestId('sidebar-new-chat').click();
        const id = await p.evaluate(async () => (await window.coop.snapshot()).state.threads[0].id);
        await p.evaluate(async id => {
            const th = (await window.coop.snapshot()).state.threads.find(t => t.id === id)!;
            await window.coop.send(id, 'Navigation fixture', th.options);
        }, id);
        await finish(p, id);
        const chat = p.getByTestId('open-chat');
        for (const link of [
            p.getByTestId('open-islands'),
            p.getByTestId('open-stats'),
            p.locator('.quota-nav button').first(),
            p.locator('.inboxlink'),
        ]) {
            await link.click();
            await chat.click();
            await expect(chat).toHaveAttribute('aria-pressed', 'true');
            await expect(p.locator('main h1')).toContainText('Navigation fixture');
        }
        await p.locator('.project').click();
        await p.locator('.project').click();
        const toggle = p.locator('.project-row .fold');
        await expect(toggle).toHaveAttribute('aria-expanded', 'true');
        await toggle.click();
        await expect(p.locator('nav .thread')).toHaveCount(0);
        await expect(p.getByTestId('sidebar-add')).toBeVisible();
        await toggle.click();
        const row = p.locator('nav .thread').filter({ hasText: 'Navigation fixture' });
        await row.click({ button: 'right' });
        await expect(p.getByRole('menuitem').first()).toBeFocused();
        await p.screenshot({ path: path.join(screens, `17-menu-${lang}.png`) });
        await p.keyboard.press('Escape');
        await expect(row).toBeFocused();
        await row.press('Shift+F10');
        await p.keyboard.press('Enter');
        const input = p.getByLabel(text('chat.threadName'));
        await input.fill('Archive fixture');
        await input.press('Enter');
        const renamed = p.locator('nav .thread').filter({ hasText: 'Archive fixture' });
        await renamed.press('Shift+F10');
        await p.keyboard.press('ArrowDown');
        await p.keyboard.press('Enter');
        await expect(renamed).toBeHidden();
        await p.locator('.archive-list summary').click();
        await expect(renamed).toBeVisible();
        await p.screenshot({ path: path.join(screens, `17-archive-${lang}.png`) });
        await renamed.click();
        await p.getByRole('button', { name: text('polish.menu'), exact: true }).click();
        await p.getByRole('menuitem', { name: text('polish.unarchive') }).click();
        await expect(p.locator('.archive-list')).toHaveCount(0);
        await p.getByTestId('open-stats').click();
        const totals = await p.locator('.stats-total').innerText();
        await chat.click();
        await renamed.click({ button: 'right' });
        await p.getByRole('menuitem', { name: text('polish.delete') }).click();
        const dialog = p.getByRole('dialog');
        await expect(dialog.getByRole('button', { name: text('tray.cancel') })).toBeFocused();
        await checkModal(p);
        await p.screenshot({ path: path.join(screens, `17-delete-${lang}.png`) });
        await dialog.getByRole('button', { name: text('polish.confirmDelete'), exact: true }).click();
        await expect(renamed).toHaveCount(0);
        await expect(p.locator('main h1')).toHaveText(text('chat.conversationWorkspace'));
        for (const d of ['threads', 'raw'])
            expect(fs.existsSync(path.join(dir, d, id + '.jsonl'))).toBe(false);
        await p.getByTestId('open-stats').click();
        await expect(p.locator('.stats-total')).toHaveText(totals, { useInnerText: true });
        await p.locator('.prefs').click();
        await p.getByTestId('remove-island').click();
        await p.getByRole('button', { name: text('settings.saveSettings'), exact: true }).click();
        await expect
            .poll(() => p.evaluate(async () => (await window.coop.snapshot()).settings.islands.length))
            .toBe(1);
        await expect(chat).toBeVisible();
        await addAgy(p);
        await p.locator('.quota-nav button').first().click();
        const panel = p
            .locator('article.panel')
            .filter({ has: p.getByRole('heading', { name: 'Antigravity', exact: true }) });
        await panel.getByTestId('quota-refresh').click();
        await expectAgyMeter(p, 'Antigravity', panel);
        await expect(panel).not.toContainText(text('polish.inactive'));
        await panel.scrollIntoViewIfNeeded();
        await p.screenshot({ path: path.join(screens, `17-quota-${lang}.png`) });
    });
test('Antigravity reports the usage subcommand error', async ({ desktop }) => {
    const p = await desktop.open(root(), 'usage-error');
    const id = await addAgy(p);
    await p.locator('.quota-nav button').first().click();
    const panel = p
        .locator('article.panel')
        .filter({ has: p.getByRole('heading', { name: 'Antigravity', exact: true }) });
    await panel.getByTestId('quota-refresh').click();
    await panel.locator('.quota-sources > summary').click();
    await expect(panel.getByRole('status')).toContainText(t('zh-TW', 'delivery.queryError'));
    await expect(panel.locator('progress')).toHaveCount(0);
    const error = await p.evaluate(async id => (await window.coop.snapshot()).quota?.[id].error, id);
    expect(error).toContain('Unsupported usage command');
    expect(error).toContain('需要較新的 agy');
});
test('protected running and task rows explain disabled deletion', async ({ desktop }) => {
    const p = await desktop.open(root(), 'approval');
    await p.locator('.addProject').click();
    await p.getByTestId('sidebar-add').click();
    await p.getByTestId('sidebar-new-chat').click();
    const id = await p.evaluate(async () => {
        const s = await window.coop.snapshot(),
            t = s.state.threads[0];
        s.settings.checkpoints.enabled = false;
        await window.coop.settings(s.settings);
        await window.coop.send(t.id, 'Pending fixture', t.options);
        return t.id;
    });
    const row = p.locator('nav .thread').first();
    await row.press('Shift+F10');
    await expect(p.getByRole('menuitem').last()).toBeDisabled();
    await expect(p.getByRole('menu')).toContainText(t('zh-TW', 'polish.busy'));
    await row.page().keyboard.press('Escape');
    await p.evaluate(id => window.coop.stop(id), id);
    await p.evaluate(async () => {
        const s = await window.coop.snapshot(),
            task = (await window.coop.task({
                op: 'create',
                project: s.state.projects[0].id,
                title: 'Task fixture',
                goal: 'test',
            })) as string;
        await window.coop.task({
            op: 'draft',
            task,
            assignments: [
                {
                    key: 'A',
                    title: 'Task thread',
                    brief: 'fixture',
                    island: s.settings.islands[1].id,
                    effort: 'high',
                    permission: 'ask',
                    deliverables: [],
                    writeScope: [],
                    dependsOn: [],
                    gate: 'auto',
                },
            ],
        });
        await window.coop.task({ op: 'approve', task });
    });
    const group = p.locator('.tasknav details').first();
    await group.locator('summary').click();
    await group.getByRole('button').first().click({ button: 'right' });
    await expect(p.getByRole('menu')).toContainText(t('zh-TW', 'polish.task'));
    await expect(p.getByRole('menuitem').last()).toBeDisabled();
});
test('four Claude conversations share at most two idle children and resume the first', async ({
    desktop,
}) => {
    const dir = root(),
        trace = path.join(dir, 'fixture-claude-starts.jsonl');
    fs.writeFileSync(trace, '');
    const p = await desktop.open(dir, 'plain');
    const ids = await p.evaluate(async () => {
        const api = window.coop,
            project = (await api.project())!,
            s = (await api.snapshot()).settings;
        s.checkpoints.enabled = false;
        await api.settings(s);
        const i = s.islands.find(i => i.provider === 'claude')!,
            ids: string[] = [];
        for (let n = 0; n < 4; n++) ids.push(await api.create(project, i.id));
        return ids;
    });
    const sequence = [...ids, ids[0]];
    for (const [step, id] of sequence.entries()) {
        await p.evaluate(async id => {
            const api = window.coop,
                t = (await api.snapshot()).state.threads.find(t => t.id === id)!;
            await api.send(id, 'fixture', t.options);
        }, id);
        await finish(p, id, step === 4 ? 2 : 1);
    }
    const starts = fs
        .readFileSync(trace, 'utf8')
        .trim()
        .split('\n')
        .map(x => JSON.parse(x));
    expect(starts).toHaveLength(5);
    expect(starts.at(-1).args).toEqual([
        '--resume',
        await p.evaluate(
            async id => (await window.coop.snapshot()).state.threads.find(t => t.id === id)!.remote,
            ids[0],
        ),
    ]);
    expect(Math.max(...starts.map(s => s.alive))).toBeLessThanOrEqual(3);
    await desktop.close();
    await expect
        .poll(
            () =>
                starts.filter(s => {
                    try {
                        process.kill(s.pid, 0);
                        return true;
                    } catch {
                        return false;
                    }
                }).length,
        )
        .toBe(0);
});

async function checkModal(p: Page) {
    const geometry = await p.evaluate(() => {
        const dialog = document.querySelector('[role=dialog]')!.getBoundingClientRect(),
            scrim = document.querySelector('.thread-scrim');
        const side = document.querySelector('aside')!,
            w = innerWidth,
            h = innerHeight;
        const blocked = [
            [1, 1],
            [w - 2, 1],
            [1, h - 2],
            [w - 2, h - 2],
            [side.clientWidth / 2, h / 2],
        ].every(([x, y]) => document.elementFromPoint(x, y) === scrim);
        side.querySelector('button')!.focus();
        return {
            blocked,
            focus: !!document.activeElement?.closest('[role=dialog]'),
            dx: Math.abs(dialog.left + dialog.width / 2 - w / 2),
            dy: Math.abs(dialog.top + dialog.height / 2 - h / 2),
        };
    });
    expect(geometry.blocked).toBe(true);
    expect(geometry.focus).toBe(true);
    expect(geometry.dx).toBeLessThanOrEqual(2);
    expect(geometry.dy).toBeLessThanOrEqual(2);
}
test('startup isolates an unfinished deletion and allows a retry from its menu', async ({ desktop }) => {
    const dir = root();
    let p = await desktop.open(dir, 'plain', true);
    await p.locator('.addProject').click();
    await p.getByTestId('sidebar-add').click();
    await p.getByTestId('sidebar-new-chat').click();
    const th = await p.evaluate(async () => (await window.coop.snapshot()).state.threads[0]);
    await desktop.close();
    const file = path.join(dir, 'state.json'),
        state = JSON.parse(fs.readFileSync(file, 'utf8'));
    state.pendingRemoval = th.id;
    fs.writeFileSync(file, JSON.stringify(state));
    const refs = path.join(dir, 'shadow', th.project + '.git', 'refs', 'coopland', th.id),
        locked = path.join(refs, 'unexpected');
    fs.mkdirSync(locked, { recursive: true });
    p = await desktop.open(dir, 'plain', true);
    const row = p.locator('.thread.pending-removal');
    await expect(row).toContainText(t('zh-TW', 'polish.removalPending'));
    await expect(p.locator('main h1')).toHaveText(t('zh-TW', 'chat.conversationWorkspace'));
    await p.locator('.inboxlink').click();
    await expect(p.locator('[data-kind=removal]')).toContainText('REMOVAL_FAILED');
    await p.screenshot({ path: path.join(screens, '17-pending-zh-TW.png') });
    fs.rmdirSync(locked);
    await row.click();
    await expect(p.getByRole('menuitem')).toHaveCount(1);
    await p.getByRole('menuitem').click();
    await checkModal(p);
    await p
        .getByRole('dialog')
        .getByRole('button', { name: t('zh-TW', 'polish.confirmDelete'), exact: true })
        .click();
    await expect(row).toHaveCount(0);
    await expect(p.locator('[data-kind=removal]')).toHaveCount(0);
});

test('project ⋯ opens its own root and edits only its own extra folders, even for duplicate names', async ({
    desktop,
}) => {
    const dir = root();
    const projects = ['one', 'two'].map(parent => {
        const folder = path.join(dir, parent, 'work');
        fs.mkdirSync(folder, { recursive: true });
        return { id: randomUUID(), name: 'work', path: fs.realpathSync.native(folder) };
    });
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ projects, tasks: [], threads: [] }));
    const p = await desktop.open(dir, 'plain', true);
    const more = p.locator('.project-row .row-more').nth(1);
    await more.click();
    await expect(p.getByRole('menuitem')).toHaveText([
        t('zh-TW', 'project.openFolder'),
        t('zh-TW', 'project.manageExtras'),
        t('zh-TW', 'project.remove'),
    ]);
    await p.getByTestId('project-open-folder').click();
    await expect
        .poll(() => desktop.application().evaluate(() => (globalThis as any).coopTest().revealed))
        .toEqual([projects[1].path]);
    await more.click();
    await p.getByTestId('project-manage-extras').click();
    const dialog = p.getByRole('dialog');
    await expect(dialog).toContainText(t('zh-TW', 'extra.hint'));
    await expect(dialog.locator('.path')).toHaveText(projects[1].path);
    await dialog.getByTestId('extra-add').click();
    const folders = () =>
        p.evaluate(async () => (await window.coop.snapshot()).state.projects.map(x => x.extra ?? []));
    await expect.poll(folders).toEqual([[], [fs.realpathSync.native(path.join(dir, 'extra'))]]);
    await p.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await more.click();
    await p.getByTestId('project-manage-extras').click();
    await dialog.getByTestId('extra-remove').click();
    await expect.poll(folders).toEqual([[], []]);
    await dialog.getByRole('button', { name: t('zh-TW', 'chat.close') }).click();
    await expect(dialog).toHaveCount(0);
});

test('project row: + offers a conversation or a task; ⋯ removes the project from CoopLand and keeps its files', async ({
    desktop,
}) => {
    const p = await desktop.open(root(), 'plain', true);
    await p.locator('.addProject').click();
    const add = p.getByTestId('sidebar-add');
    await add.click();
    await expect(p.getByRole('menuitem')).toHaveText([
        t('zh-TW', 'chat.newThread'),
        t('zh-TW', 'chat.newTask'),
    ]);
    await p.keyboard.press('Escape');
    await expect(p.getByRole('menuitem')).toHaveCount(0);
    await expect(add).toBeFocused();
    await add.click();
    await p.getByTestId('sidebar-new-chat').click();
    const folder = await p.evaluate(async () => {
        const s = await window.coop.snapshot();
        return s.state.threads.length === 1 ? s.state.projects[0].path : '';
    });
    expect(folder).not.toBe('');
    fs.writeFileSync(path.join(folder, 'keep.txt'), 'mine');
    await p
        .getByRole('button', { name: t('zh-TW', 'chat.projectMore', { name: path.basename(folder) }) })
        .click();
    await p.getByTestId('project-remove').click();
    const dialog = p.getByRole('dialog');
    await expect(dialog).toContainText(t('zh-TW', 'project.removeFiles'));
    await expect(dialog).toContainText(t('zh-TW', 'project.removeCount', { threads: '1', tasks: '0' }));
    await p.screenshot({ path: path.join(screens, '17-project-remove-zh-TW.png') });
    await dialog.getByTestId('project-remove-confirm').click();
    await expect(p.locator('.project-row')).toHaveCount(0);
    await expect
        .poll(() => p.evaluate(async () => (await window.coop.snapshot()).state.projects.length))
        .toBe(0);
    expect(fs.readFileSync(path.join(folder, 'keep.txt'), 'utf8')).toBe('mine');
});

test('a hidden sidebar comes back from every page: task, inbox, stats, settings and the conversation', async ({
    desktop,
}) => {
    const p = await desktop.open(root(), 'plain', true);
    await p.locator('.addProject').click();
    await p.evaluate(async () => {
        const api = window.coop,
            project = (await api.snapshot()).state.projects[0].id;
        await api.task({ op: 'create', project, title: '側欄測試', goal: 'g' });
    });
    const aside = p.locator('.app > aside'),
        show = p.getByTestId('sidebar-show');
    const pages: [string, () => Promise<unknown>][] = [
        [
            'task',
            () =>
                p
                    .getByRole('button', { name: /側欄測試/ })
                    .first()
                    .click(),
        ],
        ['inbox', () => p.locator('.inboxlink').click()],
        ['stats', () => p.getByRole('button', { name: t('zh-TW', 'stats.title'), exact: true }).click()],
        ['settings', () => p.locator('.prefs').click()],
    ];
    for (const [name, open] of pages) {
        await open();
        await p.locator('.sidebar-hide').click();
        await expect(aside, name).toBeHidden();
        await expect(show, name).toBeVisible();
        if (name === 'task')
            await p.screenshot({ path: path.join(screens, '17-sidebar-hidden-taskpage-zh-TW.png') });
        await show.click();
        await expect(aside, name).toBeVisible();
    }
    await p.getByRole('button', { name: t('zh-TW', 'tray.cancel') }).click();
    // The conversation keeps its own button in the header, and Ctrl+B works anywhere.
    await p.getByTestId('sidebar-add').click();
    await p.getByTestId('sidebar-new-chat').click();
    await p.locator('.sidebar-hide').click();
    await expect(show).toHaveCount(1);
    await show.click();
    await expect(aside).toBeVisible();
    await p.keyboard.press('Control+b');
    await expect(aside).toBeHidden();
    await p.keyboard.press('Control+b');
    await expect(aside).toBeVisible();
});
