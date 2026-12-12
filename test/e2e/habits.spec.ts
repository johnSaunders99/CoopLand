import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test, base, screens } from './desktop';
import { defaults } from '../../src/main/store';
import { weather } from '../../src/renderer/islands/ambience';

// 1.5.0 daily life: idle characters pick up habits from their taste table, and code-drawn props follow the day.
const island = (root: string) => {
    fs.writeFileSync(
        path.join(root, 'settings.json'),
        JSON.stringify({ ...defaults('zh-TW'), onboarded: true, mode: 'island' }),
    );
};
test('a snowy evening lights the lanterns and builds a snowman; a rainy day plants parasols', async ({
    desktop,
}) => {
    const root = fs.mkdtempSync(path.join(base, 'habits-props-'));
    island(root);
    const p = await desktop.open(root, 'plain', true);
    await p.clock.setFixedTime(new Date(2026, 11, 1, 18, 30));
    await expect(p.getByTestId('archipelago')).toHaveAttribute('data-ready', 'true');
    await p.waitForTimeout(400);
    await p.screenshot({ path: path.join(screens, 'habits-snow-evening.png') });
    let rainy = new Date(2026, 11, 1, 12);
    while (weather(rainy) !== 'rain') rainy = new Date(rainy.getTime() + 864e5);
    await p.clock.setFixedTime(rainy);
    await p.waitForTimeout(400);
    await p.screenshot({ path: path.join(screens, 'habits-rain.png') });
});
test('an idle character takes up a habit within a minute and drops it before the next real state', async ({
    desktop,
}) => {
    const root = fs.mkdtempSync(path.join(base, 'habits-idle-'));
    island(root);
    const p = await desktop.open(root, 'plain', true);
    // Fake timers so a minute of island life passes in a moment; the reload makes the page schedule on them.
    await p.clock.install({ time: new Date(2026, 11, 3, 12) });
    await p.reload();
    const arch = p.getByTestId('archipelago');
    await expect(arch).toHaveAttribute('data-ready', 'true');
    await expect(arch).toHaveAttribute('data-habits', '');
    let seen = '';
    for (let n = 0; n < 60 && !seen; n++) {
        await p.clock.runFor(1000);
        seen = (await arch.getAttribute('data-habits')) ?? '';
    }
    expect(seen).toMatch(
        /^(astra|fable):(tea|read|stretch|walk|think|wave|hop|look|fish|water|music|snack|sweep|garden)( |$)/,
    );
    await p.screenshot({ path: path.join(screens, 'habits-idle.png') });
    // A burst of frames for the review GIF.
    const frames = path.join(screens, 'habits-frames');
    fs.rmSync(frames, { recursive: true, force: true });
    fs.mkdirSync(frames);
    for (let n = 0; n < 24; n++) {
        await p.clock.runFor(250);
        await p.screenshot({ path: path.join(frames, String(n).padStart(2, '0') + '.png') });
    }
});
test('habits drawn by the Codex chat sheets play on the island', async ({ desktop }) => {
    const root = fs.mkdtempSync(path.join(base, 'habits-art-'));
    island(root);
    const p = await desktop.open(root, 'plain', true);
    await p.clock.install({ time: new Date(2026, 11, 3, 10) });
    await p.reload();
    const arch = p.getByTestId('archipelago');
    await expect(arch).toHaveAttribute('data-ready', 'true');
    let seen = '';
    for (let n = 0; n < 120 && !seen; n++) {
        await p.clock.fastForward(3000);
        seen =
            ((await arch.getAttribute('data-habits')) ?? '').match(
                /(astra|fable):(fish|water|music|snack|sweep|garden)/,
            )?.[0] ?? '';
    }
    expect(seen).not.toBe('');
    await p.clock.runFor(300);
    await p.screenshot({ path: path.join(screens, 'habits-art.png') });
    const frames = path.join(screens, 'habits-art-frames');
    fs.rmSync(frames, { recursive: true, force: true });
    fs.mkdirSync(frames);
    for (let n = 0; n < 12; n++) {
        await p.clock.runFor(300);
        await p.screenshot({ path: path.join(frames, String(n).padStart(2, '0') + '.png') });
    }
    console.log('art habit', seen);
});
test('two idle islands visit each other on a cloud, then the guest goes home', async ({ desktop }) => {
    const root = fs.mkdtempSync(path.join(base, 'habits-visit-'));
    island(root);
    const p = await desktop.open(root, 'plain', true);
    await p.clock.install({ time: new Date(2026, 11, 3, 14) });
    await p.reload();
    const arch = p.getByTestId('archipelago');
    await expect(arch).toHaveAttribute('data-ready', 'true');
    let seen = '';
    // fastForward skips the frames in between: the first visit is 3-5 minutes away.
    for (let n = 0; n < 80 && !seen; n++) {
        await p.clock.fastForward(5000);
        seen = (await arch.getAttribute('data-visit')) ?? '';
    }
    expect(seen).toMatch(/^(astra>fable|fable>astra)$/);
    const frames = path.join(screens, 'visit-frames');
    fs.rmSync(frames, { recursive: true, force: true });
    fs.mkdirSync(frames);
    // Screenshots need a painted frame, so the clock keeps flowing here (a paused clock can stall them).
    for (let n = 0; n < 36; n++) {
        await p.screenshot({ path: path.join(frames, String(n).padStart(2, '0') + '.png') });
        await p.clock.runFor(500);
    }
    await expect(arch).toHaveAttribute('data-visit', '');
});
