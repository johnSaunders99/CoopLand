import fs from 'node:fs';
import path from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import { base, enterIsland, test } from './desktop';
import { t } from '../../src/shared/i18n';

const root = () => fs.mkdtempSync(path.join(base, 'input-boxes-'));
const zh = (key: string) => t('zh-TW', key);
const button = (p: Page, key: string) => p.getByRole('button', { name: zh(key), exact: true });
const mixed = Array.from({ length: 36 }, (_, n) => '測試 A' + n).join('\n');

// Check the actual hit targets without scrolling a hidden button into view to click it.
async function fits(box: Locator, actions: Locator) {
    await expect(box).toBeInViewport({ ratio: 0.99 });
    const bottom = await box.evaluate((el: HTMLTextAreaElement) => {
        el.scrollTop = el.scrollHeight;
        if (
            el.scrollTop <= 0 ||
            el.scrollWidth > el.clientWidth + 1 ||
            getComputedStyle(el).overflowY !== 'auto'
        )
            throw Error('Expected internal vertical scrolling');
        const r = el.getBoundingClientRect();
        if (document.elementFromPoint(r.left + r.width / 2, r.bottom - 3) !== el)
            throw Error('Covered input');
        return r.bottom;
    });
    await expect(actions.first()).toBeVisible();
    const clipped = await actions.evaluateAll(
        (els, bottom) =>
            els
                .filter(el => {
                    const r = el.getBoundingClientRect();
                    return (
                        r.top < bottom - 1 ||
                        r.bottom > innerHeight + 1 ||
                        r.left < -1 ||
                        r.right > innerWidth + 1 ||
                        [r.top + 3, r.bottom - 3].some(
                            y => !el.contains(document.elementFromPoint(r.left + r.width / 2, y)),
                        )
                    );
                })
                .map(el => el.textContent),
        bottom,
    );
    expect(clipped).toEqual([]);
}

async function exercise(box: Locator, actions: Locator) {
    const p = box.page();
    await expect(box).toBeEditable();
    const limit = await box.evaluate((el: HTMLTextAreaElement) => el.maxLength);
    const word = 'W'.repeat(limit > 0 ? Math.min(limit, 4000) : 4000);
    const ime = await p.context().newCDPSession(p);
    try {
        for (const [width, height] of [
            [1024, 600],
            [1280, 720],
            [1024, 900],
        ]) {
            await test.step(width + 'x' + height + ' ' + box, async () => {
                await p.setViewportSize({ width, height });
                await box.evaluate(el => {
                    if (el.closest('.taskpage, .settings-page')) el.scrollIntoView({ block: 'center' });
                });
                for (const text of [word, mixed]) {
                    await box.fill(text);
                    await expect(box).toHaveValue(text);
                    await fits(box, actions);
                }
                // Keep the preedit active during the layout check, not just before/after it.
                await box.press('Control+End');
                await ime.send('Input.imeSetComposition', {
                    text: '組字',
                    selectionStart: 2,
                    selectionEnd: 2,
                });
                await expect(box).toHaveValue(mixed + '組字');
                await box.evaluate(el => {
                    if (el.closest('footer')) {
                        el.dispatchEvent(
                            new KeyboardEvent('keydown', {
                                key: 'Enter',
                                ctrlKey: true,
                                bubbles: true,
                                isComposing: true,
                            }),
                        );
                    }
                });
                await fits(box, actions);
                for (const target of await p
                    .locator('.group-notice button, #chat-options:not([hidden])')
                    .all())
                    await expect(target).toBeInViewport({ ratio: 0.99 });
                await ime.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
            });
        }
    } finally {
        await ime.detach();
    }
}

const composer = (p: Page) =>
    exercise(
        p.locator('.command-input textarea'),
        p.locator('.compose > .controls:not(.option-fields) button'),
    );

test('long drafts leave the send row available in both modes, focus and relay', async ({ desktop }) => {
    test.slow();
    const p = await desktop.open(root(), 'plain', true);
    await p.locator('.addProject').click();
    const input = p.locator('.command-input textarea');
    await input.fill('[[fake:plain]] 測試');
    await input.press('Control+Enter');
    await expect(p.locator('.conversation .receipt')).toBeVisible();
    await p.locator('.options-toggle').click();
    await expect(p.locator('#chat-options')).toBeVisible();
    await composer(p);
    await button(p, 'chat.focus').click();
    await expect(p.getByTestId('focus-pill')).toBeVisible();
    await composer(p);
    await button(p, 'chat.exitFocus').click();
    await p.locator('.heading-actions [aria-haspopup=menu]').click();
    await p.getByRole('menuitem', { name: zh('chat.relayToAnotherIsland') }).click();
    const dialog = p.locator('dialog.m4dialog');
    await exercise(dialog.locator('textarea:read-write'), dialog.locator('form button'));
    await dialog.getByRole('button', { name: zh('tray.cancel') }).click();
    await p.getByTestId('mode-island').click();
    await expect(p.getByTestId('island-chat')).toBeVisible();
    await expect(p.locator('#chat-options')).toBeVisible();
    await composer(p);
    await button(p, 'chat.focus').click();
    await expect(p.getByTestId('focus-pill')).toBeVisible();
    await composer(p);
    await expect(p.locator('.conversation .receipt')).toHaveCount(1);
});

test('task goal, draft paths, review and coordinator retain their actions', async ({ desktop }) => {
    test.slow();
    const p = await desktop.open(root(), 'plain', true);
    await p.locator('.addProject').click();
    await p.getByTestId('sidebar-add').click();
    await p.getByTestId('sidebar-new-task').click();
    await p.getByLabel(zh('task.taskTitle')).fill('版面測試');
    await p.getByLabel(zh('task.coordinatorIsland')).selectOption({ label: zh('island.claude') });
    const goal = p.getByLabel(zh('task.taskGoal'));
    await exercise(goal, button(p, 'task.createTask'));
    await goal.fill('檢查版面');
    await button(p, 'task.createTask').click();
    await button(p, 'task.addAssignment').click();
    const draft = p.locator('.editcards .editor');
    await draft.getByLabel(zh('task.title'), { exact: true }).fill('檢查');
    await draft.getByLabel(zh('task.reviewMethod')).selectOption('review');
    for (const key of ['task.brief', 'task.writablePathsOnePerLine', 'task.deliverablesOnePerLine']) {
        const field = draft.getByLabel(zh(key));
        await exercise(field, p.locator('.editcards ~ .actions button'));
        await field.fill(key === 'task.brief' ? '[[fake:plain]] 檢查' : '');
    }
    await button(p, 'task.approveAndDispatch').click();
    await button(p, 'task.requestChanges').click();
    await exercise(p.locator('.confirm textarea'), p.locator('.confirm button'));
    await button(p, 'board.keepTalking').click();
    await expect(button(p, 'chat.backToTaskBoard')).toBeVisible();
    await composer(p);
});

test('group input with and without the member picker and first-use notice', async ({ desktop }) => {
    const p = await desktop.open(root(), 'plain', true);
    await p.getByTestId('mode-island').click();
    await enterIsland(p, p.getByTestId('island-life-island'));
    await p.getByTestId('group-new').click();
    const box = p.locator('.group-compose textarea'),
        actions = p.locator('.group-compose button');
    await expect(p.getByTestId('group-family')).toBeVisible();
    await exercise(box, actions);
    await p.getByTestId('group-family').getByRole('checkbox').first().check();
    await p.getByTestId('group-family-add').click();
    await p.getByTestId('group-notice').getByRole('button').click();
    await expect(p.getByTestId('group-send')).toBeEnabled();
    await exercise(box, actions);
    await expect(p.getByTestId('group-log').locator('.group-msg')).toHaveCount(0);
});

test('settings text areas scroll without moving or covering Save', async ({ desktop }) => {
    test.slow();
    const p = await desktop.open(root(), 'plain', true);
    await p.locator('.prefs').click();
    await p.getByTestId('settings-tab-islands').click();
    const save = p.locator('.settings-actions button');
    await exercise(p.locator('.island-purpose textarea'), save);
    await p.getByLabel(zh('ledger.provider')).selectOption('acp');
    await exercise(p.getByLabel(zh('settings.launchArgumentsOnePerLine')), save);
    await p.getByTestId('settings-tab-quota').click();
    await exercise(p.getByLabel(zh('settings.resumeMessage')), save);
    await p.getByTestId('settings-tab-data').click();
    await exercise(p.getByLabel(zh('checkpoint.additionalExclusions')), save);
    await p.getByTestId('settings-tab-group').click();
    await exercise(p.locator('.group-card textarea').first(), save);
});

test('the journal grows inside the statistics page and keeps its note below it', async ({ desktop }) => {
    const p = await desktop.open(root(), 'plain', true);
    await p.getByTestId('open-stats').click();
    await p.locator('.stats-heat rect').last().click();
    await exercise(p.getByTestId('journal'), p.locator('.chronicle > small:last-child'));
});
