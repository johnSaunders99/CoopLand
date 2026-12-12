import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { test, enterIsland, base, screens } from './desktop';
import { defaults } from '../../src/main/store';
import { t } from '../../src/shared/i18n';

for (const language of ['zh-TW', 'de'] as const)
    test(`fresh catalogs, custom IDs and conversation-only Turbo (${language})`, async ({ desktop }) => {
        const root = fs.mkdtempSync(path.join(base, 'models-')),
            cfg = defaults(language),
            [codex, claude] = cfg.islands,
            agy = {
                ...codex,
                id: randomUUID(),
                provider: 'acp' as const,
                preset: 'antigravity',
                name: 'Antigravity',
                args: ['acp'],
            };
        fs.writeFileSync(
            path.join(root, 'settings.json'),
            JSON.stringify({ ...cfg, islands: [codex, claude, agy], onboarded: true, mode: 'island' }),
        );
        const p = await desktop.open(root, 'plain', true, { language }),
            chat = p.getByTestId('island-chat'),
            picker = chat.getByTestId('model-picker'),
            effort = chat.getByLabel('effort', { exact: true }),
            button = (key: string) => p.getByRole('button', { name: t(language, key), exact: true }),
            shot = (name: string) => p.screenshot({ path: path.join(screens, `23-${name}-${language}.png`) });
        for (const [island, model] of [
            [claude, 'opus'],
            [codex, 'fixture'],
            [agy, 'gemini-4-carbon'],
        ] as const) {
            await enterIsland(p, p.getByTestId('island-' + island.id));
            await button('modes.options').click();
            await expect(picker.locator(`option[value="${model}"]`)).toHaveCount(1);
            if (island !== agy) await p.locator('button.brand').click();
        }
        expect(await p.evaluate(async () => (await window.coop.snapshot()).state.threads.length)).toBe(0);
        await picker.selectOption(':other-model:');
        await chat.getByRole('textbox', { name: t(language, 'models.other') }).fill('custom-fixture');
        await picker.selectOption('gemini-4-carbon');
        await effort.selectOption('low');
        await picker.selectOption('gemini-pro-orchestrator');
        await expect(effort).toHaveValue('');
        await expect(effort.locator('option')).toHaveCount(1);
        await expect(chat.getByText(t(language, 'models.reset'))).toBeVisible();
        await picker.selectOption('gemini-4-carbon');
        await effort.selectOption('low');
        const mode = chat.getByLabel(t(language, 'chat.mode'), { exact: true });
        await mode.selectOption('turbo');
        await expect(chat.locator('.turbo-warning')).toBeVisible();
        await picker.evaluate((e: HTMLSelectElement) => {
            const b = e.getBoundingClientRect();
            e.size = 8;
            Object.assign(e.style, {
                position: 'fixed',
                left: b.x + 'px',
                bottom: innerHeight - b.bottom + 'px',
                zIndex: 100,
                width: '270px',
                height: 'auto',
            });
        });
        try {
            await shot('models');
        } finally {
            await picker.evaluate(e => {
                e.removeAttribute('size');
                e.removeAttribute('style');
            });
        }
        await button('modes.options').click();
        await shot('warning');
        await button('modes.folder').click();
        const input = chat.locator('textarea');
        await input.fill('[[fake:twice]]');
        await button('chat.send').click();
        const audits = chat.locator('details.turbo-record');
        await expect(audits).toHaveCount(2);
        await expect(chat.locator('.approval')).toHaveCount(0);
        await audits.last().locator('summary').click();
        await expect(audits.last().locator('pre')).toContainText('fixture 2');
        await shot('records');
        await button('modes.options').click();
        await mode.selectOption('default');
        await button('modes.options').click();
        await input.fill('[[fake:approval]]');
        await button('chat.send').click();
        await chat.getByRole('button', { name: t(language, 'inbox.deny'), exact: true }).click();
        await expect(audits).toHaveCount(2);
        await expect(chat.locator('.receipt')).toHaveCount(2);
        await p.locator('.prefs').click();
        await p.locator('.tabs').getByRole('button', { name: agy.name, exact: true }).click();
        const def = p.getByLabel(t(language, 'models.defaultMode'), { exact: true });
        await def.selectOption('turbo');
        await def.scrollIntoViewIfNeeded();
        await shot('settings');
        await button('settings.saveSettings').click();
        await expect
            .poll(() =>
                p.evaluate(async () => (await window.coop.snapshot()).settings.islands.at(-1)?.defaultMode),
            )
            .toBe('turbo');
    });
