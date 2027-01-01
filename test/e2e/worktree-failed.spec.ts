import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { base, screens, test } from './desktop';
import { t } from '../../src/shared/i18n';

// 12/14: an isolated assignment whose worktree could not be made has a failed attempt without a conversation.
// Its "open conversation" threw, half-changed the view and opened nothing; now there is simply nothing to open.
test('a failed worktree start shows why, offers no conversation, and leaves navigation working', async ({
    desktop,
}) => {
    test.setTimeout(90000);
    const p = await desktop.open(fs.mkdtempSync(path.join(base, 'wt-failed-')), 'plain', true);
    const errors: string[] = [];
    p.on('pageerror', e => errors.push(e.message));
    await p.evaluate(async () => {
        const api = window.coop,
            project = (await api.project())!,
            island = (await api.snapshot()).settings.islands[0].id;
        const id = (await api.task({ op: 'create', title: '失敗測試', goal: 'g', project, island }))!;
        await api.task({
            op: 'draft',
            task: id,
            assignments: [
                {
                    key: 'A',
                    island,
                    brief: '[[fake:plain]]',
                    title: 'A',
                    writeScope: [],
                    deliverables: [],
                    dependsOn: [],
                    effort: 'high',
                    permission: 'full',
                    gate: 'auto',
                    isolate: true,
                },
            ],
        });
        await api.task({ op: 'approve', task: id });
    });
    // The test project is not a git repository, so the worktree cannot be made.
    await expect
        .poll(async () =>
            p.evaluate(
                async () =>
                    (await window.coop.snapshot()).state.tasks[0].assignments[0].attempts.at(-1)?.status,
            ),
        )
        .toBe('failed');
    await p.getByRole('button', { name: /● 失敗測試/ }).click();
    await p.getByTestId('board-more').click();
    const card = p.locator('.workcard[data-key="A"]');
    await expect(card).toContainText(t('zh-TW', 'worktree.notGit'));
    await expect(card.getByRole('button', { name: t('zh-TW', 'inbox.openThread'), exact: true })).toHaveCount(
        0,
    );
    await card.click();
    await expect(card).toBeVisible();
    await p.screenshot({ path: path.join(screens, 'worktree-failed-zh-TW.png') });
    await p.getByTestId('mode-island').click();
    await expect(p.getByTestId('archipelago')).toBeVisible();
    expect(errors).toEqual([]);
});
