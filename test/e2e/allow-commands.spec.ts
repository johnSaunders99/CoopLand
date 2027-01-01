import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { base, screens, test } from './desktop';
import { expectTip } from './tip';
import { t } from '../../src/shared/i18n';

// 2a: a Codex assignment asks to run a command; the button allows it and the rest of that attempt's commands.
test("2a: allow an assignment's commands from its approval card", async ({ desktop }) => {
    test.setTimeout(90000);
    const root = fs.mkdtempSync(path.join(base, 'allow-')),
        p = await desktop.open(root, 'plain', true);
    await p.evaluate(async () => {
        const api = window.coop,
            project = (await api.project())!,
            s = await api.snapshot(),
            island = s.settings.islands.find(i => i.provider === 'codex')!.id;
        const id = (await api.task({ op: 'create', title: '允許命令', goal: '跑命令', project, island }))!;
        await api.task({
            op: 'draft',
            task: id,
            assignments: [
                {
                    key: 'A',
                    island,
                    brief: '[[fake:approval]]',
                    title: '跑命令',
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
    await p.getByRole('button', { name: /● 允許命令/ }).click();
    await p.getByTestId('board-more').click();
    const card = p.locator('.workcard[data-key="A"]'),
        button = card.getByTestId('allow-commands');
    await expect(button).toHaveText(t('zh-TW', 'allow.button', { key: 'A' }), { timeout: 30000 });
    await expectTip(button, t('zh-TW', 'allow.hint'));
    await p.screenshot({ path: path.join(screens, 'allow-commands.png') });
    await button.click();
    await expect(button).toBeHidden();
    await expect
        .poll(() =>
            p.evaluate(async () => {
                const s = await window.coop.snapshot(),
                    a = s.state.tasks.at(-1)!.assignments[0];
                return !!a.allowCommands && a.allowCommands === a.attempts.at(-1)!.id;
            }),
        )
        .toBe(true);
});
