import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { base, screens, test } from './desktop';
const root = () => fs.mkdtempSync(path.join(base, 'files-'));
async function chat(p: Page, message: string) {
    await p.getByRole('button', { name: '新增專案', exact: false }).first().click();
    await p.getByLabel('島', { exact: true }).selectOption({ label: 'Claude 島' });
    await p.getByRole('button', { name: '＋ 新對話', exact: true }).click();
    await p.getByRole('textbox', { name: '訊息', exact: true }).fill(message);
    await p.getByRole('button', { name: '送出 ↑' }).click();
}

test('project view: the tree marks the new file, the code marks its lines, and a turn opens it at that turn', async ({
    desktop,
}) => {
    test.setTimeout(90000);
    const dir = root(),
        p = await desktop.open(dir, 'plain', true),
        notes = path.join(dir, 'project', 'notes.txt');
    await chat(p, '[[fake:preview]]');
    const allow = p.getByRole('button', { name: '允許', exact: true });
    await allow.click();
    await allow.click();
    await expect(p.locator('.cp-summary:enabled').last()).toBeVisible();
    await p.getByTestId('files-open').click();
    const panel = p.getByTestId('files-panel');
    await expect(panel).toBeVisible();
    const file = panel.locator('[data-testid=tree-file][data-path="notes.txt"]');
    await expect(file.locator('.dot.added')).toBeVisible();
    await file.click();
    await expect(panel.locator('.file-head')).toContainText('對話開始前 → 現在');
    await expect(panel.locator('.code-line[data-line="1"]')).toHaveAttribute('data-mark', 'added');
    await expect(panel.locator('.code-line[data-line="1"] code')).toHaveText('beta');
    await panel.getByTestId('only-changed').check();
    await expect(panel.getByTestId('tree-file')).toHaveCount(1);
    await p.screenshot({ path: path.join(screens, 'files-panel.png') });
    await panel.getByRole('button', { name: '放大', exact: true }).click();
    await expect(p.locator('.chat-main')).toBeHidden();
    await panel.getByRole('button', { name: '縮回', exact: true }).click();
    await expect(p.locator('.chat-main')).toBeVisible();
    await panel.locator('.panel-head button').last().click();
    await expect(panel).toBeHidden();
    // From the turn's changed files: the panel opens at that turn and file.
    await p.locator('.cp-summary:enabled').last().click();
    await p.locator('.cp-file').filter({ hasText: 'notes.txt' }).getByTestId('open-in-files').click();
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId('files-scope')).not.toHaveValue('');
    await expect(panel.locator('.file-head')).toContainText('這一回合結束時的內容');
    await expect(panel.locator('.code-line[data-line="1"]')).toHaveAttribute('data-mark', 'added');
    // Read-only: the file is exactly what the turn left.
    expect(fs.readFileSync(notes, 'utf8')).toBe('beta\n');
});
