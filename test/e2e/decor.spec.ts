import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test, base, screens } from './desktop';
import { defaults } from '../../src/main/store';

// 2026-12-11 F2: decor bought in the 生活 shop stands on its island (Codex chat prop sheet), the campfire lit at night.
test('bought decor stands on its island by day and the campfire burns at night', async ({ desktop }) => {
    const root = fs.mkdtempSync(path.join(base, 'decor-')),
        d = defaults('zh-TW');
    const terrains = ['meadow', 'glacier'],
        at = Date.UTC(2026, 11, 1);
    const islands = terrains.map((terrain, n) => ({
        ...d.islands[n % d.islands.length],
        id: crypto.randomUUID(),
        name: terrain,
        character: n ? 'luna' : 'terra',
        theme: terrain,
    }));
    fs.writeFileSync(
        path.join(root, 'settings.json'),
        JSON.stringify({ ...d, onboarded: true, mode: 'island', islands }),
    );
    const items = ['books', 'flowerPot', 'teaTable', 'bench', 'campfire', 'telescope'];
    const placements = islands.flatMap(i => items.map(item => ({ item, island: i.id, at })));
    fs.writeFileSync(
        path.join(root, 'life.json'),
        JSON.stringify({ purchases: [], affinity: {}, placements, announcements: [] }),
    );
    const p = await desktop.open(root, 'plain', true);
    await p.clock.setFixedTime(new Date(2026, 11, 3, 12));
    const arch = p.getByTestId('archipelago');
    await expect(arch).toHaveAttribute('data-ready', 'true');
    expect((await p.evaluate(() => window.coop.snapshot())).placements).toHaveLength(12);
    await p.waitForTimeout(400);
    await p.screenshot({ path: path.join(screens, 'decor-day.png') });
    await p.clock.setFixedTime(new Date(2026, 11, 3, 21));
    await p.waitForTimeout(1200);
    await p.screenshot({ path: path.join(screens, 'decor-night.png') });
    await p.getByTestId('open-life').first().click();
    await expect(p.getByTestId('life-page')).toBeVisible();
    await expect(p.getByTestId('life-balance')).toBeVisible();
    await p.waitForTimeout(300);
    await p.screenshot({ path: path.join(screens, 'life-page-zh-TW.png') });
});
