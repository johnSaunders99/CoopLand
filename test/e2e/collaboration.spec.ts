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
        [target, source] = s.islands;
    s.onboarded = true;
    s.checkpoints.enabled = false;
    s.islands.push({
        ...target,
        id: uuid(),
        name: 'DeepSeek',
        provider: 'acp',
        preset: 'dsh',
        args: ['--profile', 'acp'],
    });
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(s));
    return { root, target, source };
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
test('four editable workflow drafts never send a turn', async ({ desktop }) => {
    const { root, source } = islands(),
        p = await desktop.open(root, 'plain', true);
    await enterIsland(p, p.getByTestId('island-' + source.id));
    const chat = p.getByTestId('island-chat');
    for (const kind of ['handoff', 'opinion', 'panel', 'until']) {
        await p.getByTestId('collab-menu').click();
        await p.locator('.collab-choices select').first().selectOption(kind);
        await button(p, 'collab.insert').click();
        await expect(chat.locator('textarea')).toHaveValue(/Reply to the user in .+coopland_start_worker/);
    }
    expect((await p.evaluate(() => window.coop.snapshot())).state.threads).toHaveLength(0);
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
