import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { screens, test } from './desktop';
import { fixtureGit, seed } from '../fixtures/shadow';
import { t } from '../../src/shared/i18n';

// A separate worktree end to end: the fake edits only the worktree; the project folder changes when you press merge.
test('separate worktree: the change waits for your merge, undo puts it back, removal keeps the shared node_modules', async ({
    desktop,
}) => {
    test.setTimeout(120000);
    // Like m5.spec.ts: the git fixture helpers only work under .cache/test.
    const parent = path.resolve('.cache/test');
    fs.mkdirSync(parent, { recursive: true });
    const root = fs.mkdtempSync(path.join(parent, 'worktree-ui-')),
        cwd = path.join(root, 'project'),
        config = path.join(root, 'gitconfig');
    fs.writeFileSync(config, '');
    process.env.GIT_CONFIG_GLOBAL = config;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    process.env.GIT_CEILING_DIRECTORIES = root;
    seed(cwd, false);
    fs.mkdirSync(path.join(cwd, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(cwd, 'node_modules', 'pkg', 'index.js'), 'keep');
    const readme = fs.readFileSync(path.join(cwd, 'README.md'), 'utf8'),
        head = fixtureGit(cwd, 'rev-parse', 'HEAD').toString().trim();
    try {
        const p = await desktop.open(root, 'plain', true);
        await p.evaluate(async () => {
            const api = window.coop,
                project = (await api.project())!,
                island = (await api.snapshot()).settings.islands[0].id;
            const id = (await api.task({
                op: 'create',
                title: '隔離工作',
                goal: '在獨立工作區改檔',
                project,
                island,
            }))!;
            await api.task({
                op: 'draft',
                task: id,
                assignments: [
                    {
                        key: 'A',
                        island,
                        brief: '[[fake:edit]]',
                        title: '改檔',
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
        await p.getByRole('button', { name: /● 隔離工作/ }).click();
        await p.getByTestId('board-more').click();
        const card = p.locator('.workcard[data-key="A"]').getByTestId('worktree-card');
        await expect(card.getByTestId('worktree-merge')).toBeEnabled({ timeout: 60000 });
        expect(fs.readFileSync(path.join(cwd, 'README.md'), 'utf8')).toBe(readme);
        await card.locator('summary').click();
        await expect(card.locator('.wt-files li')).toHaveCount(4);
        await p.screenshot({ path: path.join(screens, 'worktree-card.png') });
        await card.getByTestId('worktree-merge').click();
        await expect(card).toContainText(t('zh-TW', 'worktree.appliedNote', { n: 4 }));
        expect(fs.readFileSync(path.join(cwd, 'README.md'), 'utf8')).toContain('fake edit');
        expect(fixtureGit(cwd, 'rev-parse', 'HEAD').toString().trim()).toBe(head);
        await card.getByTestId('worktree-undo').click();
        await expect(card).toContainText(t('zh-TW', 'worktree.undoneNote'));
        expect(fs.readFileSync(path.join(cwd, 'README.md'), 'utf8')).toBe(readme);
        p.once('dialog', d => void d.accept());
        await card.getByTestId('worktree-remove').click();
        await p.getByTestId('ended-toggle').click();
        await expect(p.locator('.workcard[data-key="A"]')).toContainText(t('zh-TW', 'worktree.removedNote'));
        expect(fs.readFileSync(path.join(cwd, 'node_modules', 'pkg', 'index.js'), 'utf8')).toBe('keep');
        expect(fixtureGit(cwd, 'worktree', 'list').toString().trim().split('\n')).toHaveLength(1);
    } finally {
        delete process.env.GIT_CONFIG_GLOBAL;
        delete process.env.GIT_CONFIG_NOSYSTEM;
        delete process.env.GIT_CEILING_DIRECTORIES;
    }
});
