import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { test, enterIsland, base } from './desktop';
import { defaults, uuid } from '../../src/main/store';
import { t } from '../../src/shared/i18n';
const dir = () => fs.mkdtempSync(path.join(base, 'collab-'));
const button = (p: Page, k: string) => p.getByRole('button', { name: t('zh-TW', k), exact: true });
function islands() {
    const root = dir(),
        s = defaults(),
        [target, source] = s.islands,
        guest = uuid();
    s.onboarded = true;
    s.checkpoints.enabled = false;
    s.islands.push({
        ...target,
        id: guest,
        name: 'DeepSeek',
        provider: 'acp',
        preset: 'dsh',
        args: ['--profile', 'acp'],
    });
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(s));
    return { root, target, source, guest };
}
const prompt =
    '[[coop-review]]\nReview each decision without editing.\nInclude the reasoning for the final recommendation.';
const delegate = (island: string) =>
    '[[coop-tool]] ' +
    JSON.stringify({
        name: 'start_worker',
        args: { island, prompt, title: 'Independent review', access: 'readonly' },
    });
test('DeepSeek stays neutral during a delayed probe then presents the installed Harness', async ({
    desktop,
}) => {
    const p = await desktop.open(dir(), 'dsh-delayed', true, { firstRun: true });
    await expect(p.getByTestId('agent-deepseek-checking')).toHaveText(/檢查中/);
    await expect(p.locator('.featured-grid [data-testid="agent-deepseek"]')).toHaveCount(0);
    await expect(p.getByTestId('agent-dsh').locator('input')).toBeChecked();
});
test('island chat delegates with consent, shows the visitor and route, reports completion and preserves parentage', async ({
    desktop,
}) => {
    const { root, source, target } = islands();
    let p = await desktop.open(root, 'collab-demo', true);
    await enterIsland(p, p.getByTestId('island-' + source.id));
    const chat = p.getByTestId('island-chat');
    await chat.locator('textarea').fill(delegate(target.id));
    await button(p, 'modes.folder').click();
    await button(p, 'chat.send').click();
    await expect(chat.locator('.collab-prompt')).toContainText(prompt);
    await button(p, 'inbox.allow').click();
    await expect(chat.locator('.work-line')).toContainText('Independent review');
    await expect(p.locator('.room-hit[data-character="astra"]')).toBeVisible();
    await p.getByTestId('room-back').click();
    await expect(p.getByTestId('archipelago')).toHaveAttribute('data-worker-routes', '1');
    await expect(p.getByTestId('archipelago')).toHaveAttribute('data-reports', /^[1-9]/, { timeout: 15000 });
    await expect
        .poll(() =>
            p.evaluate(async () => {
                const s = await window.coop.snapshot(),
                    w = s.state.threads.find(t => t.delegatedFrom);
                return w ? s.logs[w.delegatedFrom!.thread].filter(e => e.kind === 'turn.ended').length : 0;
            }),
        )
        .toBe(2);
    /* 24a: the parent row says the report reached it. */ const parentTitle = await p.evaluate(async () => {
        const s = await window.coop.snapshot(),
            w = s.state.threads.find(t => t.delegatedFrom)!;
        return s.state.threads.find(t => t.id === w.delegatedFrom!.thread)!.title;
    });
    await p.getByTestId('mode-agent').click();
    await p
        .locator('aside button.thread')
        .filter({ hasText: parentTitle.slice(0, 12) })
        .first()
        .click();
    await expect(p.locator('.work-line').first()).toContainText('回報：已送達');
    await p.screenshot({ path: '.cache/e2e/screens/24a-report-delivered.png' });
    await desktop.close();
    p = await desktop.open(root, 'plain');
    const state = await p.evaluate(async () => (await window.coop.snapshot()).state),
        w = state.threads.find(t => t.delegatedFrom)!;
    expect(state.threads.find(t => t.id === w.delegatedFrom!.thread)?.project).toBe(w.project);
});
test('approve a worker from the parent, follow the nested sidebar, and return to the same card', async ({
    desktop,
}) => {
    const p = await desktop.open(dir(), 'plain', true);
    const parent = await p.evaluate(async () => {
        const api = window.coop,
            settings = (await api.snapshot()).settings;
        settings.checkpoints.enabled = false;
        settings.collab!.autoResume = false;
        await api.settings(settings);
        const project = (await api.project())!,
            source = settings.islands.find(i => i.provider === 'claude')!,
            target = settings.islands.find(i => i.provider === 'codex')!,
            id = await api.create(project, source.id);
        await api.rename(id, 'Parent review');
        await api.send(
            id,
            '[[coop-tool]] ' +
                JSON.stringify({
                    name: 'start_worker',
                    args: {
                        island: target.id,
                        prompt: '[[fake:approval]]',
                        title: 'Check files',
                        access: 'ask',
                    },
                }),
            { permission: 'ask', model: '', effort: '' },
        );
        return id;
    });
    await p.locator('nav button.thread').filter({ hasText: 'Parent review' }).click();
    await p
        .locator('.conversation .approval')
        .getByRole('button', { name: t('zh-TW', 'inbox.allow'), exact: true })
        .click();
    const card = p.locator('.conversation .work-line').filter({ hasText: 'Check files' }),
        request = card.locator('.approval'),
        group = p.locator('nav .thread-group[data-parent="' + parent + '"]'),
        toggle = group.locator('.worker-toggle'),
        child = group.locator('.thread-children button.thread');
    await expect(card.locator('.work-meta')).toContainText(t('zh-TW', 'task.awaitingApproval'));
    await expect(card.locator('.work-meta')).toContainText(t('zh-TW', 'collab.ask'));
    await expect(request).toContainText('cmd /c echo coopland-probe');
    await expect(request.getByRole('button', { name: t('zh-TW', 'inbox.allowForThread') })).toHaveCount(0);
    await expect(request.getByTestId('allow-worker-commands')).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(child).toContainText('Check files');
    const a = (await group.locator('.thread-parent button.thread').boundingBox())!,
        b = (await child.boundingBox())!;
    expect(b.x).toBe(a.x);
    expect(b.width).toBe(a.width);
    const parentIcon = (await group
        .locator('.thread-parent button.thread .island-icon')
        .first()
        .boundingBox())!;
    expect((await child.locator('.island-icon').first().boundingBox())!.x).toBeGreaterThan(parentIcon.x);
    expect(b.y).toBeGreaterThan(a.y);
    await p.screenshot({ path: '.cache/e2e/screens/27-parent-approval.png' });
    await request.getByRole('button', { name: t('zh-TW', 'inbox.allow'), exact: true }).click();
    await expect(request).toHaveCount(0);
    await expect(card).toHaveAttribute('data-status', 'completed');
    expect(
        await p.evaluate(async () => {
            const s = await window.coop.snapshot(),
                w = s.state.threads.find(t => t.delegatedFrom)!;
            return s.logs[w.id].find(e => e.kind === 'approval.resolved')?.data.decision;
        }),
    ).toBe('allow');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await child.click();
    await expect(child).toHaveClass(/selected/);
    const back = p.getByTestId('back-to-parent');
    await expect(back).toHaveText(t('zh-TW', 'collab.back', { title: 'Parent review' }));
    await back.click();
    await expect(card).toBeInViewport();
    await expect(card.locator('.work-open')).toBeFocused();
    await card.locator('.worker-open').click();
    await expect(back).toBeVisible();
});
test('deny, allow a directed pair, then revoke it in settings', async ({ desktop }) => {
    const { root, source, target } = islands(),
        p = await desktop.open(root, 'plain', true);
    await enterIsland(p, p.getByTestId('island-' + source.id));
    const chat = p.getByTestId('island-chat'),
        send = async () => {
            await chat.locator('textarea').fill(delegate(target.id));
            const folder = button(p, 'modes.folder');
            if (await folder.isVisible()) await folder.click();
            await button(p, 'chat.send').click();
        };
    await send();
    await button(p, 'inbox.deny').click();
    await expect(chat.locator('.bubble.assistant').last()).toContainText('User denied');
    await send();
    await button(p, 'collab.always').click();
    const count = () =>
        p.evaluate(
            async () => (await window.coop.snapshot()).state.threads.filter(t => t.delegatedFrom).length,
        );
    await expect.poll(count).toBe(1);
    await expect
        .poll(() =>
            p.evaluate(
                async () =>
                    (await window.coop.snapshot()).logs[
                        (await window.coop.snapshot()).state.threads.find(t => !t.delegatedFrom)!.id
                    ].filter(e => e.kind === 'turn.ended').length,
            ),
        )
        .toBe(3);
    await send();
    await expect.poll(count).toBe(2);
    await p.locator('.prefs').click();
    await button(p, 'collab.revoke').click();
    await button(p, 'settings.saveSettings').click();
    await expect
        .poll(() =>
            p.evaluate(async () => {
                const s = await window.coop.snapshot();
                return s.logs[s.state.threads.find(t => !t.delegatedFrom)!.id].filter(
                    e => e.kind === 'turn.ended',
                ).length;
            }),
        )
        .toBe(5);
    await send();
    await expect(button(p, 'collab.always')).toBeVisible();
    await button(p, 'inbox.deny').click();
});
test('discussion needs fresh consent for mixed seats and cancellation preserves the unsent draft', async ({
    desktop,
}) => {
    const { root, source } = islands(),
        p = await desktop.open(root, 'plain', true);
    await enterIsland(p, p.getByTestId('island-' + source.id));
    const box = p.getByTestId('island-chat').locator('textarea');
    const question = 'Compare the two approaches without implementing either.';
    await box.fill(question);
    await button(p, 'modes.folder').click();
    await expect(button(p, 'chat.send')).toBeEnabled();
    await p.getByTestId('collab-menu').click();
    await expect(p.getByTestId('promote-thread-open')).toBeDisabled();
    await p.getByTestId('open-council').click();
    const dialog = p.getByTestId('council-dialog'),
        seats = dialog.getByTestId('council-island'),
        consent = dialog.getByTestId('council-text-consent'),
        start = dialog.getByTestId('council-start');
    await expect(dialog.getByTestId('council-question')).toHaveValue(question);
    await expect(seats).toHaveCount(2);
    await expect(seats.first()).toHaveValue(source.id);
    await seats.last().selectOption({ label: 'DeepSeek' });
    await expect(consent).not.toBeChecked();
    await expect(start).toBeDisabled();
    await consent.check();
    await expect(start).toBeEnabled();
    await dialog.getByTestId('mode-compare').click();
    await expect(consent).not.toBeChecked();
    await expect(start).toBeDisabled();
    await dialog.getByRole('button', { name: t('zh-TW', 'tray.cancel'), exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(box).toHaveValue(question);
    const snap = await p.evaluate(() => window.coop.snapshot());
    expect(snap.state.threads).toHaveLength(0);
    expect(snap.state.tasks).toHaveLength(0);
    expect(snap.councils).toEqual([]);
});

test('execution allows ACP implementation but reserves independent review for another read-only island', async ({
    desktop,
}) => {
    const { root, source, target, guest } = islands(),
        p = await desktop.open(root, 'plain', true);
    await enterIsland(p, p.getByTestId('island-' + source.id));
    const chat = p.getByTestId('island-chat'),
        box = chat.locator('textarea');
    await box.fill('Start the original discussion.');
    await button(p, 'modes.folder').click();
    await button(p, 'chat.send').click();
    await expect(chat.locator('.receipt').last()).toContainText(t('zh-TW', 'chat.done'));
    const before = await p.evaluate(() => window.coop.snapshot());
    const goal = 'Check the recovery path.';
    await box.fill(goal);
    await p.getByTestId('collab-menu').click();
    await p.getByTestId('promote-thread-open').click();
    const form = p.getByTestId('promote-thread'),
        impl = form.getByTestId('work-impl'),
        review = form.getByTestId('work-reviewer');
    await expect(form.getByLabel(t('zh-TW', 'task.taskGoal'))).toHaveValue(goal);
    await impl.selectOption(guest);
    await expect(impl).toHaveValue(guest);
    await form.locator('input[name="inspection"][value="reviewer"]').check();
    await expect(review.locator('option', { hasText: 'DeepSeek' })).toBeDisabled();
    await review.selectOption(target.id);
    await impl.selectOption(source.id);
    await expect(review.locator('option[value="' + source.id + '"]')).toBeDisabled();
    await expect(review.locator('option', { hasText: 'DeepSeek' })).toBeDisabled();
    await expect(review).toHaveValue(target.id);
    await form.getByRole('button', { name: t('zh-TW', 'tray.cancel'), exact: true }).click();
    await expect(form).toBeHidden();
    await expect(box).toHaveValue(goal);
    const after = await p.evaluate(() => window.coop.snapshot());
    expect(after.state.tasks).toHaveLength(0);
    expect(after.state.threads.map(t => t.id)).toEqual([before.state.threads[0].id]);
    expect(after.logs[before.state.threads[0].id].filter(e => e.kind === 'turn.started')).toHaveLength(1);
});

test('Codex MCP tools use the right approval boundary', async ({ desktop }) => {
    const { root, target } = islands(),
        p = await desktop.open(root, 'plain', true);
    await enterIsland(p, p.getByTestId('island-' + target.id));
    const chat = p.getByTestId('island-chat');
    for (const [index, kind] of ['builtin', 'external-allow', 'external-deny', 'fields'].entries()) {
        const external = kind.startsWith('external'),
            allow = kind === 'builtin' || kind === 'external-allow';
        await chat.locator('textarea').fill('[[fake:elicit-' + (external ? 'external' : kind) + ']]');
        if (!index) await button(p, 'modes.folder').click();
        await button(p, 'chat.send').click();
        if (external) {
            await expect(chat).toContainText('fixture_server');
            await expect(chat).toContainText('"topic": "fixture"');
            await button(p, allow ? 'inbox.allow' : 'inbox.deny').click();
        }
        await expect
            .poll(() =>
                p.evaluate(async () => {
                    const s = await window.coop.snapshot(),
                        log = s.logs[s.state.threads[0]?.id] ?? [];
                    return {
                        turns: log.filter(e => e.kind === 'turn.ended').length,
                        cards: log.filter(e => e.kind === 'approval.requested').length,
                        reply: log
                            .filter(e => e.kind === 'message.done' && e.data.role === 'assistant')
                            .at(-1)?.data.text,
                    };
                }),
            )
            .toEqual({
                turns: index + 1,
                cards: Math.min(index, 2),
                reply: JSON.stringify({
                    action: allow ? 'accept' : 'decline',
                    content: allow ? {} : null,
                    _meta: null,
                }),
            });
    }
});
