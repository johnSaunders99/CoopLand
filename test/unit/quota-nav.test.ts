import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { QuotaNav } from '../../src/renderer/quota';
import { tr } from '../../src/shared/i18n';
import type { Snapshot } from '../../src/shared/types';

const hour = 3600000;
function snapshot(now: number) {
    const island = (id: string, name: string, provider: string) => ({ id, name, provider, preset: provider });
    const quota = (id: string, usedPct: number, resetsAt: number) => ({
        island: id,
        provider: 'codex',
        observedAt: now,
        allowed: true,
        windows: [{ id: 'w', label: 'Weekly', usedPct, resetsAt }],
    });
    return {
        settings: {
            islands: [
                island('near', 'NearIsland', 'codex'),
                island('calm', 'CalmIsland', 'claude'),
                island('old', 'OldIsland', 'codex'),
            ],
        },
        quota: {
            near: quota('near', 85, now + hour),
            calm: quota('calm', 42.5, now + hour),
            // Read a day ago at 98%; its reset time has passed since.
            old: { ...quota('old', 98, now - hour), observedAt: now - 24 * hour },
        },
        acp: {},
    } as unknown as Snapshot;
}
const button = (html: string, name: string) =>
    html.match(new RegExp(`<button[^>]*>(?:(?!</button>).)*${name}(?:(?!</button>).)*</button>`))?.[0] ?? '';

test('sidebar quota: only an island near its limit stays in view; a window past its reset does not count', () => {
    const html = renderToStaticMarkup(
        React.createElement(QuotaNav, { s: snapshot(Date.now()), open: () => {} }),
    );
    const [inView, folded = ''] = html.split('<details');
    expect(inView).toContain('NearIsland');
    expect(inView).not.toContain('CalmIsland');
    expect(inView).not.toContain('OldIsland');
    expect(folded).toContain(tr('quota.otherIslands', { n: 2 }));
    expect(folded).toContain('CalmIsland');
    expect(folded).toContain('OldIsland');
    // Near: highlighted, with its reset time. Calm: percentage only, the reset time stays in the tooltip.
    expect(button(html, 'NearIsland')).toContain('q80');
    expect(button(html, 'NearIsland').split('<small>')[1]).toMatch(/85%.+·/);
    expect(button(html, 'CalmIsland').split('<small>')[1]).toMatch(/^Weekly 42\.5%<\/small>/);
    expect(button(html, 'CalmIsland')).toMatch(/title="Weekly 42\.5% · /);
    // Past its reset: not red, and no countdown to a time that has gone by.
    expect(button(html, 'OldIsland')).not.toContain('q95');
    expect(button(html, 'OldIsland').split('<small>')[1]).toMatch(/^Weekly 98% · /);
    expect(button(html, 'OldIsland').split('<small>')[1]).not.toContain(
        tr('quota.resetWindow', { date: '', remaining: '' }).trim().slice(0, 2),
    );
});

test('sidebar quota: with no island near its limit, one line folds them all', () => {
    const s = snapshot(Date.now()) as unknown as {
        quota: Record<string, { windows: { usedPct: number }[] }>;
    };
    s.quota.near.windows[0].usedPct = 10;
    const html = renderToStaticMarkup(
        React.createElement(QuotaNav, { s: s as unknown as Snapshot, open: () => {} }),
    );
    expect(html.split('<details')[0]).not.toContain('Island');
    expect(html).toContain(tr('quota.allIslands', { n: 3 }));
});
