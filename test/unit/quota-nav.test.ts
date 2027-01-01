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
        provider: id === 'calm' ? 'claude' : 'codex',
        source: id === 'calm' ? 'claude-usage' : 'codex-read',
        observedAt: now,
        allowed: true,
        windows: [{ id: id === 'calm' ? 'seven_day' : 'primary', label: 'Weekly', usedPct, resetsAt }],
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

test('sidebar quota: keep all islands in order, show only live remaining values', () => {
    const html = renderToStaticMarkup(
        React.createElement(QuotaNav, { s: snapshot(Date.now()), open: () => {} }),
    );
    expect(html).not.toMatch(/<details|Weekly/);
    expect(html.indexOf('NearIsland')).toBeLessThan(html.indexOf('CalmIsland'));
    expect(button(html, 'NearIsland')).toContain('15%');
    expect(button(html, 'CalmIsland')).toContain('57.5%');
    expect(button(html, 'OldIsland')).not.toMatch(/progress|%|q95/);
    expect(button(html, 'OldIsland')).not.toContain(tr('evidence.stale'));
});

test('sidebar quota: 98% used leaves 2%; missing or mismatched sources have no meter', () => {
    const s = snapshot(Date.now());
    const nav = () => renderToStaticMarkup(React.createElement(QuotaNav, { s, open: () => {} }));
    const near = s.quota!.near;
    near.windows[0].usedPct = 98;
    expect(button(nav(), 'NearIsland')).toContain('2%');
    for (const bad of [{ source: undefined }, { source: 'claude-event' }, { provider: 'claude' }]) {
        s.quota!.near = { ...near, ...bad } as typeof near;
        const target = button(nav(), 'NearIsland');
        expect(target).toContain('NearIsland');
        expect(target).not.toMatch(/progress|%|data-login/);
    }
});

test('sidebar quota: no threshold hides a row or inserts a countdown', () => {
    const s = snapshot(Date.now());
    s.quota!.near.windows[0].usedPct = 10;
    const html = renderToStaticMarkup(React.createElement(QuotaNav, { s, open: () => {} }));
    expect(html.match(/data-quota-island/g)).toHaveLength(3);
    expect(button(html, 'NearIsland')).toContain('90%');
    expect(html.match(/<time /g)).toHaveLength(2);
    expect(button(html, 'NearIsland')).toContain(new Date(s.quota!.near.observedAt).toISOString());
});

test('an assignment handoff needs separate full access and progress confirmations', () => {
    const { d, acp, native } = relayForm();
    const settings = defaults('zh-TW');
    settings.islands.push(acp);
    const t = { id: 'source', assignment: 'unit', task: 'task', island: native.id } as Thread;
    const s = {
        settings,
        state: {
            threads: [t],
            tasks: [
                {
                    id: 'task',
                    assignments: [{ id: 'unit', key: 'A', attempts: [{ failure: { progress: 'unknown' } }] }],
                },
            ],
        },
        models: {},
        logs: {},
    } as unknown as Snapshot;
    const html = renderToStaticMarkup(React.createElement(RelayForm, { s, t, d, done: () => {} }));
    expect(html).toContain(tr('board.accept', { key: 'A', island: acp.name, access: tr('models.turbo') }));
    expect(html).toContain(tr('board.ack'));
    expect(button(html, tr('quota.sendRelay'))).toContain('disabled');
});
