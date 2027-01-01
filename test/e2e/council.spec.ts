import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { t } from '../../src/shared/i18n';
import { defaults } from '../../src/main/store';
import { base, screens, test } from './desktop';

test('a council revises independently; adoption fills a draft and promotion keeps the original thread', async ({
    desktop,
}) => {
    test.setTimeout(90000);
    const root = fs.mkdtempSync(path.join(base, 'council-'));
    const cfg = defaults('zh-TW');
    cfg.mode = 'agent';
    cfg.onboarded = true;
    cfg.checkpoints.enabled = false;
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(cfg));
    const p = await desktop.open(root, 'plain', true);
    const label = (key: string) => t('zh-TW', key);
    const button = (key: string) => p.getByRole('button', { name: label(key), exact: true });
    const box = p.getByRole('textbox', { name: label('chat.message'), exact: true });
    const snap = () => p.evaluate(() => window.coop.snapshot());
    await p.locator('.addProject').click();
    await p.getByLabel(label('chat.island'), { exact: true }).selectOption(cfg.islands[0].id);
    await button('chat.newThread').click();
    await box.fill('Discuss recovery before implementation.');
    await button('chat.send').click();
    await expect(p.locator('.bubble.user')).toHaveCount(1);
    await expect(button('chat.send')).toBeVisible();
    const initial = await snap();
    const origin = initial.state.threads[0].id;
    const question = 'How should interrupted conversations recover?';
    await box.fill(question);
    await p.getByTestId('collab-menu').click();
    await p.getByTestId('open-council').click();
    const dialog = p.getByTestId('council-dialog');
    await expect(dialog.getByTestId('council-question')).toHaveValue(question);
    const seats = dialog.getByTestId('council-island');
    await expect(seats).toHaveCount(2);
    await expect(seats.first()).toHaveValue(cfg.islands[0].id);
    await expect(seats.last()).toHaveValue(cfg.islands[1].id);
    await dialog.getByTestId('council-rounds').selectOption('2');
    await p.screenshot({ path: path.join(screens, 'council-setup.png') });
    await dialog.getByTestId('council-start').click();
    await expect(dialog).toBeHidden();
    const card = p.getByTestId('council-card');
    const decision = async () => {
        await expect(card).toHaveAttribute('data-phase', 'deciding', { timeout: 30000 });
        const rows = card.getByTestId('council-score').locator('tbody tr');
        await expect(rows).toHaveCount(2);
        for (const n of [0, 1]) await expect(rows.nth(n).locator('td')).toHaveText(['4', '2', '3', '5']);
        await expect(card.getByTestId('council-select--1')).toHaveCount(0);
    };
    await decision();
    await card.getByTestId('council-select-0').click();
    await expect(card).toContainText('Proposal from fixture north');
    await card.getByTestId('council-select-1').click();
    await expect(card).toContainText('Proposal from fixture south');
    await expect(card).toContainText('Add a restart test');
    await p.screenshot({ path: path.join(screens, 'council-decision.png') });
    await card.getByTestId('council-revise').click();
    await card.getByTestId('council-feedback').fill('Include missing receipts.');
    await card.getByTestId('council-send-feedback').click();
    await expect(card.getByTestId('council-feedback')).toHaveCount(0);
    await decision();
    await expect(card.getByTestId('council-revise')).toBeDisabled();
    const reviewed = await snap();
    expect(reviewed.councils?.[0].entries.filter(e => e.status === 'completed')).toHaveLength(8);
    expect(reviewed.state.threads.filter(th => th.council?.origin === origin)).toHaveLength(8);
    await card.getByTestId('council-select-1').click();
    await expect(card).toContainText('Proposal from fixture south (revised)');
    await card.getByTestId('council-adopt').click();
    await expect(card).toHaveAttribute('data-phase', 'adopted');
    await expect(box).toHaveValue(/Proposal from fixture south \(revised\)/);
    const adopted = await box.inputValue();
    expect(adopted.startsWith(question + '\n\n')).toBe(true);
    const before = await snap();
    expect(before.logs[origin].filter(e => e.kind === 'turn.started')).toHaveLength(1);
    expect(before.state.tasks).toHaveLength(0);

    await p.getByTestId('collab-menu').click();
    await p.getByTestId('promote-thread-open').click();
    const promote = p.getByTestId('promote-thread');
    await expect(promote.getByLabel(label('task.taskGoal'))).toHaveValue(adopted);
    await promote.getByLabel(label('task.taskTitle')).fill('Recovery plan');
    await promote.getByRole('button', { name: label('task.createTask'), exact: true }).click();
    await expect(p.locator('.taskpage .taskgoal')).toContainText('Proposal from fixture south (revised)');
    const result = await snap();
    expect(result.state.tasks).toHaveLength(1);
    const task = result.state.tasks[0];
    expect(task).toMatchObject({
        title: 'Recovery plan',
        goal: adopted,
        phase: 'draft',
        coordinator: { thread: origin },
    });
    expect(result.state.threads.find(th => th.id === origin)).toMatchObject({
        task: task.id,
        role: 'coordinator',
    });
    expect(result.state.threads).toHaveLength(before.state.threads.length);
    expect(result.logs[origin].filter(e => e.kind === 'turn.started')).toHaveLength(1);
});
