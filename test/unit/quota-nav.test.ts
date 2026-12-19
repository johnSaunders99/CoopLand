import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { QuotaNav, RelayForm, relayDestination } from '../../src/renderer/quota';
import { defaults } from '../../src/main/store';
import { tr } from '../../src/shared/i18n';
import { relayOptions, type RelayDraft, type Snapshot, type Thread } from '../../src/shared/types';

const hour = 3600000;
function relayForm() {
    const settings = defaults('zh-TW');
    const [native] = settings.islands;
    const acp = { ...native, id: 'acp', provider: 'acp' as const, name: 'ACP', effort: 'high', model: 'm' };
    settings.islands.push(acp);
    const s = { settings, state: { threads: [] }, logs: {} } as unknown as Snapshot;
    const t = { id: 'source', assignment: 'a' } as Thread;
    const appendix = '\n\n## ' + tr('relay.assignmentPaths') + '\n- (writeScope) docs/';
    const d: RelayDraft = {
        text: 'Summary' + appendix,
        appendix,
        island: acp.id,
        access: 'turbo',
        options: { model: '', effort: '', permission: 'full' },
    };
    const render = (draft: RelayDraft) =>
        renderToStaticMarkup(React.createElement(RelayForm, { s, t, d: draft, done: () => {} }));
    return { d, acp, native, render };
}

test('relay offers ask and Turbo explicitly, with the approved appendix visible but not editable', () => {
    const { d, acp, render } = relayForm();
    const selected = relayDestination({ ...d, access: 'full' }, acp);
    const html = render(selected);
    expect(selected.options).toMatchObject({ model: 'm', effort: 'high', permission: 'full' });
    expect(html).toContain(tr('chat.permissions'));
    expect(html).toContain('<option value="ask">' + tr('chat.askEachTime'));
    expect(html).toContain('<option value="full" selected="">' + tr('models.turboOption'));
    expect(html).not.toContain('value="read"');
    expect(html).toContain(tr('models.warning'));
    expect(html).toContain('>Summary</textarea>');
    expect(html).toMatch(/<textarea readonly=""[^>]+>## [^<]*\(writeScope\) docs\/<\/textarea>/i);
    const ask = render(relayDestination({ ...d, access: 'ask' }, { ...acp, defaultMode: 'turbo' }));
    expect(ask).toContain('value="ask" selected=""');
    expect(ask).not.toContain(tr('models.warning'));
});

test('a temporary downgrade is explained, and switching back to ACP restores the requested Turbo', () => {
    const { d, acp, native, render } = relayForm();
    const downgraded = relayDestination(d, native);
    const notice = tr('relay.fallbackAsk', { permission: tr('models.turbo') });
    const html = render(downgraded);
    expect(html).toContain('value="ask" selected=""');
    expect(html).toContain(notice);
    expect(html).toContain(tr('chat.fullAccess'));
    const restored = relayDestination(downgraded, acp);
    expect(restored.options.permission).toBe('full');
    expect(render(restored)).not.toContain(notice);
    expect(restored.text).toBe(d.text);
    expect(relayOptions('full', acp, ['ask']).permission).toBe('ask');
    expect(relayOptions('turbo', acp, ['ask']).permission).toBe('ask');
});

test('read-only relay locks the permission and disables islands unable to preserve it', () => {
    const { d, native, render } = relayForm();
    const html = render(relayDestination({ ...d, access: 'read' }, native));
    expect(html).toContain(tr('relay.readOnlyRequired'));
    expect(html).toMatch(/<option value="acp" disabled=""/);
    expect(html).toMatch(/<select disabled=""><option value="read" selected=""/);
    expect(html).not.toMatch(/value="(ask|full)"/);
});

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
