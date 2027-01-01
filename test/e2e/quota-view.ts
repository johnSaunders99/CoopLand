import { expect, type Locator, type Page } from '@playwright/test';
import { quotaView } from '../../src/shared/quota';

// The tape includes an inactive bucket. Show both supported groups when
// no default exists, but never give the selected model another group's bar.
export async function expectAgyMeter(p: Page, name: string, detail: Locator) {
    const read = () =>
        p.evaluate(async name => {
            const s = await window.coop.snapshot();
            const island = s.settings.islands.find(i => i.name === name)!;
            return {
                island,
                settings: s.settings,
                quota: s.quota,
                loginBlocked: s.loginBlocked,
                raw: s.quota?.[island.id],
                models: s.models,
                acp: s.acp,
                modelStatus: s.modelStatus,
            };
        }, name);
    await expect.poll(async () => (await read()).raw?.source).toBe('agy-usage');
    const s = await read();
    expect(s.raw?.windows).toHaveLength(4);
    expect(s.raw?.windows.some(w => w.inactive)).toBe(true);
    const current = quotaView(s, s.island).displayWindows;
    const summary = detail.locator('.quota-sources:not([open]) > summary');
    if (await summary.count()) await summary.click();
    await expect(detail.locator('.quota-window')).toHaveCount(current.length);
    const row = p.locator('.quota-row').filter({ has: p.getByText(name, { exact: true }) });
    if (!current.length) {
        await expect(row.locator('progress')).toHaveCount(0);
        await expect(row).not.toContainText('%');
        return;
    }
    const left = Math.min(...current.map(w => w.remainingPct));
    await expect(row.locator('progress')).toHaveJSProperty('value', left);
    for (const [index, w] of current.entries())
        await expect(detail.locator('.quota-window progress').nth(index)).toHaveJSProperty(
            'value',
            w.remainingPct,
        );
}
