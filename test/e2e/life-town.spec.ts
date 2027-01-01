import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { defaults } from '../../src/main/store';
import { base, screens, test } from './desktop';

test('town: borrow, watch, reopen, then cancel a separate tea invitation', async ({ desktop }) => {
    test.setTimeout(60000);
    const root = fs.mkdtempSync(path.join(base, 'town-'));
    fs.writeFileSync(
        path.join(root, 'settings.json'),
        JSON.stringify({ ...defaults('zh-TW'), mode: 'island', onboarded: true }),
    );
    const page = await desktop.open(root, 'plain', true);
    await page.evaluate(async () => {
        const api = window.coop;
        await api.group.create({
            title: 'Park',
            members: (await api.snapshot()).settings.islands.map(i => i.id),
        });
    });
    await page.getByTestId('open-town').click();
    await expect(page.getByTestId('town-map')).toHaveAttribute('data-ready', 'true');
    await page.getByTestId('town-loan').click();
    await page.getByTestId('town-journal').click();
    await expect(page.getByTestId('town-entry')).toHaveCount(1, { timeout: 18000 });
    await page.screenshot({ path: path.join(screens, 'town-diary.png') });
    expect(
        await page.evaluate(async () => ({
            purchases: (await window.coop.life.read()).purchases.length,
            round: await window.coop.tea.read(),
            messages: (await window.coop.group.read()).groups[0].messages.length,
        })),
    ).toEqual({ purchases: 0, round: null, messages: 0 });
    await desktop.close();

    const next = await desktop.open(root, 'plain');
    await next.setViewportSize({ width: 850, height: 720 });
    await next.getByTestId('open-town').click();
    await next.getByTestId('town-journal').click();
    await expect(next.getByTestId('town-entry')).toHaveCount(1);
    expect(await next.evaluate(async () => (await window.coop.town.read()).items[0].slot)).toBe('park-2');
    await next.getByTestId('town-tea').click();
    await expect(next.getByTestId('tea-panel')).toBeVisible();
    await next.getByTestId('tea-close').click();
    expect(await next.evaluate(() => window.coop.tea.read())).toBeNull();
    await next.getByTestId('town-lounge').click();
    await expect(next.getByTestId('group-chat')).toBeVisible();
});
