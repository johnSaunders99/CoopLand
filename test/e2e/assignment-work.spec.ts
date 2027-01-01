import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test, base, screens } from './desktop';
import { t } from '../../src/shared/i18n';

// Task board convergence: the coordinator's work panel lists the task's assignment workers with the same rows as
// its own subagents, opens their conversation, and stops them through the task engine.
test('the coordinator work panel lists assignment workers and stops them', async ({ desktop }) => {
    const root = fs.mkdtempSync(path.join(base, 'assignment-work-'));
    const p = await desktop.open(root, 'plain', true);
    await p.evaluate(async () => {
        const api = window.coop,
            project = (await api.project())!,
            island = (await api.snapshot()).settings.islands[0].id;
        const id = (await api.task({
            op: 'create',
            title: '面板收斂',
            goal: '檢查工作面板',
            project,
            island,
        }))!;
        await api.task({
            op: 'draft',
            task: id,
            assignments: [
                {
                    key: 'B',
                    island,
                    brief: '[[fake:approval]]',
                    title: '等批准的工作',
                    writeScope: [],
                    deliverables: [],
                    dependsOn: [],
                    effort: 'high',
                    permission: 'ask',
                    gate: 'auto',
                },
            ],
        });
        await api.task({ op: 'approve', task: id });
    });
    await p.getByRole('button', { name: /● 面板收斂/ }).click();
    await p.getByTestId('board-more').click();
    const b = p.locator('.workcard[data-key="B"]');
    await expect(b).toContainText(t('zh-TW', 'task.awaitingApproval'));
    await b.getByRole('button', { name: t('zh-TW', 'inbox.openThread') }).click();
    await p
        .getByTestId('peer-switch')
        .getByRole('button', { name: t('zh-TW', 'board.coordinatorShort'), exact: true })
        .click();
    await p.getByTestId('work-chip').click();
    const panel = p.getByTestId('work-panel'),
        row = panel.getByTestId('panel-item');
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute('data-status', 'running');
    await expect(row.locator('b')).toHaveText('B 等批准的工作');
    await expect(row).toContainText(t('zh-TW', 'task.assignment'));
    await expect(row).toContainText(t('zh-TW', 'task.awaitingApproval'));
    await row.locator('.panel-pick').click();
    await expect(
        panel
            .getByTestId('panel-detail')
            .getByRole('button', { name: new RegExp(t('zh-TW', 'collab.open')) }),
    ).toBeVisible();
    await p.screenshot({ path: path.join(screens, 'assignment-work-panel-zh-TW.png') });
    await row.getByRole('button', { name: t('zh-TW', 'chat.stop') }).click();
    await expect
        .poll(() =>
            p.evaluate(
                async () =>
                    (await window.coop.snapshot()).state.tasks[0].assignments[0].attempts.at(-1)!.status,
            ),
        )
        .toBe('stopped');
    await expect(row).toHaveAttribute('data-status', 'stopped');
    // The detail button opens the worker's own conversation.
    await panel
        .getByTestId('panel-detail')
        .getByRole('button', { name: new RegExp(t('zh-TW', 'collab.open')) })
        .click();
    await expect(
        p.getByTestId('peer-switch').getByRole('button', { name: 'B', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
});
