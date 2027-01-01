import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { base, screens, test } from './desktop';
import { islandPng } from '../../src/main/island-png';
const root = () => fs.mkdtempSync(path.join(base, 'files-'));
async function chat(p: Page, message: string) {
    await p.getByRole('button', { name: '新增專案', exact: false }).first().click();
    await p.getByLabel('島', { exact: true }).selectOption({ label: 'Claude 島' });
    await p.locator('button.new-thread').click();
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

test('project images, text and annotated lines enter the draft without sending', async ({ desktop }) => {
    const dir = root();
    const p = await desktop.open(dir, 'plain', true);
    const project = path.join(dir, 'project');
    fs.writeFileSync(path.join(project, 'island.png'), islandPng(16));
    fs.writeFileSync(path.join(project, 'sample.md'), 'one\ntwo\nthree');
    await chat(p, 'hello');
    await p.getByTestId('files-open').click();
    const panel = p.getByTestId('files-panel');
    await panel.locator('[data-path="island.png"]').click();
    await expect(panel.getByTestId('file-image')).toBeVisible();
    await expect(p.locator('.draft-parts')).toHaveCount(0);
    await panel.getByTestId('file-attach').click();
    await p.locator('.draft-parts .picture-preview').click();
    await expect(p.locator('.picture-full[open]')).toBeVisible();
    await p.keyboard.press('Escape');
    await panel.locator('[data-path="sample.md"]').click();
    await panel.getByTestId('file-attach').click();
    await panel.locator('[data-line="2"] .ln').click();
    await panel.locator('textarea').fill('調整第二行');
    await panel.getByTestId('file-quote').click();
    await expect(p.locator('.draft-parts .part')).toHaveCount(3);
    await expect(p.locator('.draft-parts')).toContainText('sample.md:2–2');
    await expect(p.locator('.bubble.user')).toHaveCount(1);
    expect(fs.readFileSync(path.join(project, 'sample.md'), 'utf8')).toBe('one\ntwo\nthree');
});
