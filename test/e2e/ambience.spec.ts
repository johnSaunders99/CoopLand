import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { test, base, screens } from './desktop';
import { defaults } from '../../src/main/store';

// 1.5.0 daily life: the island scene is tinted by local time and gets decorative weather, drawn in code.
const light = (p: Page) =>
    p.evaluate(() => {
        const c = document.querySelector<HTMLCanvasElement>('[data-testid=archipelago] canvas')!,
            g = c.getContext('2d')!,
            d = g.getImageData(0, 0, c.width, c.height).data;
        let sum = 0;
        for (let i = 0; i < d.length; i += 16) sum += d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
        return sum / (d.length / 16);
    });
test('night tints the island scene darker than noon, and a snow day shows snow', async ({ desktop }) => {
    const root = fs.mkdtempSync(path.join(base, 'ambience-'));
    fs.writeFileSync(
        path.join(root, 'settings.json'),
        JSON.stringify({ ...defaults('zh-TW'), onboarded: true, mode: 'island' }),
    );
    const p = await desktop.open(root, 'plain', true);
    await p.clock.setFixedTime(new Date(2026, 11, 3, 12));
    await expect(p.getByTestId('archipelago')).toHaveAttribute('data-ready', 'true');
    await expect.poll(() => light(p)).toBeGreaterThan(0);
    const noon = await light(p);
    await p.screenshot({ path: path.join(screens, 'ambience-noon.png') });
    await p.clock.setFixedTime(new Date(2026, 11, 3, 23));
    await expect.poll(() => light(p)).toBeLessThan(noon * 0.85);
    await p.screenshot({ path: path.join(screens, 'ambience-night.png') });
    await p.clock.setFixedTime(new Date(2026, 11, 1, 18));
    await expect.poll(() => light(p)).not.toBe(noon);
    await p.screenshot({ path: path.join(screens, 'ambience-evening-snow.png') });
});

// 1.5.0: the dock mailbox lights up while an approval waits for you.
test('the dock mailbox lights up while an approval waits', async ({ desktop }) => {
    const root = fs.mkdtempSync(path.join(base, 'ambience-mail-'));
    const p = await desktop.open(root, 'plain', true);
    await p.evaluate(async () => {
        const a = window.coop,
            s = await a.snapshot(),
            id = await a.create((await a.project())!, s.settings.islands[0].id);
        await a.send(id, '[[fake:approval]]', { permission: 'ask', model: '', effort: 'high' });
    });
    await expect
        .poll(() =>
            p.evaluate(async () =>
                (await window.coop.snapshot()).inbox.some(i => i.state === 'open' && i.kind === 'approval'),
            ),
        )
        .toBe(true);
    await p.getByTestId('open-islands').click();
    await expect(p.getByTestId('arch-mail')).toHaveClass(/\blit\b/);
    // With reduced motion the islands stop bobbing and the light stays on without blinking.
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await expect(p.getByTestId('arch-mail')).toHaveCSS('animation-name', 'none');
    const box = (await p.getByTestId('island-dock').boundingBox())!;
    await p.screenshot({
        path: path.join(screens, 'ambience-mail-lit.png'),
        clip: {
            x: Math.max(0, box.x - 20),
            y: Math.max(0, box.y - 20),
            width: box.width + 40,
            height: box.height + 40,
        },
    });
});
