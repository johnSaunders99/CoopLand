import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test, base, screens } from './desktop';
import { defaults } from '../../src/main/store';

// 2026-12-11 new family members drawn through the Codex desktop chat, plus Gemini Carbon / Hydrogen.
test('the new family members stand on their islands', async ({ desktop }) => {
    const root = fs.mkdtempSync(path.join(base, 'family-')),
        d = defaults('zh-TW');
    const keys = ['sonnet', 'haiku', 'terra', 'luna', 'carbon', 'gemini_s'];
    const islands = keys.map((k, n) => ({
        ...d.islands[n % d.islands.length],
        id: crypto.randomUUID(),
        name: k,
        character: k,
    }));
    fs.writeFileSync(
        path.join(root, 'settings.json'),
        JSON.stringify({ ...d, onboarded: true, mode: 'island', islands }),
    );
    const p = await desktop.open(root, 'plain', true);
    await p.clock.setFixedTime(new Date(2026, 11, 3, 12));
    const arch = p.getByTestId('archipelago');
    await expect(arch).toHaveAttribute('data-ready', 'true');
    await p.waitForTimeout(400);
    await p.screenshot({ path: path.join(screens, 'family-islands.png') });
});
