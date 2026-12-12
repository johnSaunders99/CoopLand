import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { screens, test } from './desktop';
import { fingerprint, seed } from '../fixtures/shadow';
for (const provider of ['codex', 'claude'])
    test(`M5 ${provider} 檢查點、工具歸屬與原始索引`, async ({ desktop }) => {
        test.setTimeout(120000);
        const parent = path.resolve('.cache/test');
        fs.mkdirSync(parent, { recursive: true });
        const root = fs.mkdtempSync(path.join(parent, 'm5-ui-')),
            cwd = path.join(root, 'project'),
            file = (n: string) => path.join(cwd, n);
        seed(cwd, false);
        const before = fingerprint(file('.git')),
            original = fs.readFileSync(file('README.md'));
        try {
            const p = await desktop.open(root, 'plain', true);
            await p.locator('.addProject').click();
            await p
                .getByLabel('島', { exact: true })
                .selectOption({ label: provider === 'codex' ? 'Codex 島' : 'Claude 島' });
            await p.getByRole('button', { name: '＋ 新對話', exact: true }).click();
            const send = async (mode: string) => {
                await p.getByLabel('訊息', { exact: true }).fill(`[[fake:${mode}]]`);
                await p.getByRole('button', { name: '送出 ↑' }).click();
            };
            await send('edit');
            const block = p.locator('.cp').first();
            await block.getByRole('button', { name: /檔案變動 4/ }).click();
            await expect(block.getByRole('heading', { name: '這個回合期間的變動' })).toBeVisible();
            await expect(block.locator('.cp-file')).toHaveCount(4);
            await block.getByRole('button', { name: /修改.*README.md/ }).click();
            await expect(block.getByLabel('逐行差異')).toContainText('+fake edit');
            if (provider === 'codex') {
                await p.screenshot({ path: path.join(screens, 'm5-diff.png') });
                const restore = block.getByRole('button', { name: '還原這個回合…' });
                await restore.click();
                const dialog = p.getByRole('dialog');
                await expect(dialog.locator('input:checked')).toHaveCount(4);
                await expect(dialog.getByLabel(/dist\/out.js/)).toBeChecked();
                await p.screenshot({ path: path.join(screens, 'm5-restore.png') });
                const confirm = () => dialog.getByRole('button', { name: '還原 4 個檔' }).click();
                await confirm();
                await expect(block.getByText('已還原 4 個檔（失敗 0）')).toBeVisible();
                expect(fs.readFileSync(file('README.md'))).toEqual(original);
                expect(fs.readFileSync(file('old.txt'), 'utf8')).toBe('old\n');
                expect(fs.existsSync(file('src/fake-new.ts'))).toBe(false);
                const bin = path.join(root, 'fake-trash');
                expect(fs.existsSync(path.join(bin, fs.readdirSync(bin)[0], 'src/fake-new.ts'))).toBe(true);
                expect(fs.existsSync(file('dist/out.js'))).toBe(false);
                await block.getByRole('button', { name: '復原這次還原' }).click();
                await confirm();
                await expect(block.getByText('已復原 4 個檔（失敗 0）')).toBeVisible();
                await expect(block.getByRole('button', { name: '已復原', exact: true })).toBeDisabled();
                expect(fs.readFileSync(file('README.md'), 'utf8')).toBe(
                    original.toString() + 'fake edit\r\n',
                );
                expect(fs.existsSync(file('src/fake-new.ts'))).toBe(true);
                expect(fs.existsSync(file('old.txt'))).toBe(false);
                await send('edit-slow');
                await expect(restore).toBeDisabled();
                await expect(block.getByText('同一專案還有回合在進行', { exact: true })).toBeVisible();
                await expect(restore).toBeEnabled();
            }
        } finally {
            await desktop.close();
            expect(fingerprint(file('.git'))).toEqual(before);
        }
    });
