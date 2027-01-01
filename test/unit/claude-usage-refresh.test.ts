import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store } from '../../src/main/store';
import { QuotaNav, UsagePage } from '../../src/renderer/quota';
import { tr } from '../../src/shared/i18n';
import { normalizeQuota, quotaLifetime } from '../../src/shared/quota';
import { tempDir } from '../fixtures/temp-dir';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async original => ({
    ...(await original<typeof import('node:child_process')>()),
    spawn,
}));
vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const start = Date.parse('2026-12-30T01:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
const empty = { rate_limits_available: true, rate_limits: null };
const limits = [
    { kind: 'session', group: 'session', percent: 0, is_active: true, resets_at: iso(start + 3600000) },
    { kind: 'weekly_all', group: 'weekly', percent: 38, is_active: false, resets_at: iso(start + 7200000) },
    { kind: 'weekly_scoped', group: 'weekly', percent: 88, is_active: true },
];
const sample = { rate_limits_available: true, rate_limits: { limits }, private: 'NEVER_STORE' };
let service: Service;
afterEach(() => {
    service?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.useRealTimers();
});

function setup() {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(start);
    const root = tempDir(path.resolve('.cache/test/claude-usage-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.settings.rawDays = 1;
    const s = (service = new Service(db, () => {}));
    const i = db.settings.islands.find(x => x.provider === 'claude')!;
    const opts = { model: '', effort: '', permission: 'ask' as const };
    const id = s.create(s.project(root), i.id, opts);
    const reads: string[] = [];
    const users: string[] = [];
    const raw = vi.spyOn(db, 'raw');
    const peer = {
        cold: empty as object,
        hold: false,
        expired: '' as '' | 'cold' | 'warm',
        pending: undefined as (() => void) | undefined,
        packet: (_packet: object) => {},
    };
    spawn.mockImplementation((_exe, args: string[]) => {
        const cold = args.includes('--no-session-persistence');
        const child = Object.assign(new EventEmitter(), {
            stdin: new PassThrough(),
            stdout: new PassThrough(),
            stderr: new PassThrough(),
            signalCode: null,
            exitCode: null,
        });
        const emit = (frame: object) => child.stdout.write(JSON.stringify(frame) + '\n');
        if (!cold) peer.packet = emit;
        child.stdin.on('data', chunk => {
            const m = JSON.parse(String(chunk));
            const reply = (response: object) =>
                emit({
                    type: 'control_response',
                    response: { subtype: 'success', request_id: m.request_id, response },
                });
            queueMicrotask(() => {
                if (m.type === 'user') {
                    const text = m.message.content[0].text;
                    users.push(text);
                    if (text === 'hold') return;
                    vi.setSystemTime(start);
                    emit({ type: 'system', subtype: 'init', session_id: 'chat' });
                    if (text === '/usage')
                        emit({
                            type: 'assistant',
                            message: { id: 'row', content: [] },
                            session_id: 'chat',
                            usage_report: { rate_limits: { limits }, session: { private: 'NEVER_STORE' } },
                        });
                    emit({
                        type: 'result',
                        subtype: 'success',
                        session_id: 'chat',
                        usage: { input_tokens: 7, output_tokens: 2 },
                    });
                } else if (m.request.subtype === 'initialize') reply({});
                else if (m.request.subtype === 'get_usage') {
                    reads.push(cold ? 'cold' : 'warm');
                    if (peer.expired === (cold ? 'cold' : 'warm')) {
                        emit({
                            type: 'control_response',
                            response: {
                                subtype: 'error',
                                request_id: m.request_id,
                                error: 'OAuth token revoked NEVER_STORE',
                            },
                        });
                        return;
                    }
                    if (!cold && peer.hold) peer.pending = () => reply(sample);
                    else reply(cold ? peer.cold : sample);
                }
            });
        });
        return child;
    });
    const send = async (text: string) => {
        s.send(id, text, opts);
        await vi.waitFor(() => expect(users).toContain(text));
        if (text !== 'hold') await vi.waitFor(() => expect(s.active.has(id)).toBe(false));
    };
    return {
        s,
        id,
        i,
        reads,
        peer,
        send,
        users,
        raw,
        root,
        refresh: () => s.quota(i.id, 'refresh'),
        q: () => s.limits.values[i.id],
    };
}

test('same empty isolated read, first no chat and then a warm idle connection with two windows', async () => {
    const { s, i, send, refresh, reads, q, users, raw, root } = setup();
    await refresh();
    expect(reads).toEqual(['cold']);
    expect(q().claudeHistory).toEqual([]);
    expect(users).toEqual([]);
    await send('first');
    expect(q().windows).toEqual([]);
    vi.setSystemTime(start + 5000);
    await Promise.all([refresh(), refresh()]);
    expect(users).toEqual(['first']);
    expect(reads).toEqual(['cold', 'cold', 'warm']);
    expect(q()).toMatchObject({
        windows: [],
        allowed: null,
        claudeQuery: { at: start + 5000, result: 'unconfirmed', reason: 'empty' },
        claudeHistory: [
            { id: 'five_hour', usedPct: 0, observedAt: start, source: 'claude-session' },
            { id: 'seven_day', usedPct: 38, observedAt: start, source: 'claude-session' },
        ],
    });
    expect(s.limits.confirmed(i.id, q())).toBe(false);
    expect(s.collab['quotaSnapshot'](i, '')).toMatchObject({ known: false, windows: [], allowed: null });
    const snap = s.snapshot();
    snap.settings = { ...snap.settings, islands: [i] };
    const [current, details] = render(h(UsagePage, { s: snap })).split('data-testid="quota-details"');
    const nav = render(h(QuotaNav, { s: snap, open: () => {} }));
    for (const html of [current, nav]) {
        expect(html).toContain('62%');
        expect(html).not.toContain('12%');
    }
    expect(current).toContain(tr('r61Meter.sessionCache'));
    expect(current).toContain(iso(start));
    expect(details).toContain('62%');
    expect(details).toContain('100%');
    expect(details).not.toContain('12%');
    expect(JSON.stringify(raw.mock.calls)).not.toMatch(/NEVER_STORE|coopland-usage:/);
    expect(fs.readFileSync(path.join(root, 'quota.json'), 'utf8')).not.toContain('NEVER_STORE');
    vi.setSystemTime(start + 9000);
    await refresh();
    expect(q().claudeHistory?.[0].observedAt).toBe(start);
});

test('no borrowing on automatic reads, profile mismatch, a successful control read, or an expired turn', async () => {
    const { s, i, send, refresh, reads, peer, q } = setup();
    await send('first');
    const a = s.idleClaudeForUsage(i.id)!;
    expect(a.usageReady({ ...i, home: 'different' })).toBe(false);
    expect(a.usageReady({ ...i, id: 'different' })).toBe(false);
    expect(a.usageReady({ ...i, proxyMode: 'off' })).toBe(false);
    await s.limits.refresh(i.id, true);
    peer.cold = { rate_limits_available: true, rate_limits: { five_hour: { utilization: 13 } } };
    await refresh();
    expect(q().windows[0].usedPct).toBe(13);
    peer.cold = empty;
    vi.setSystemTime(start + quotaLifetime);
    await refresh();
    expect(reads).toEqual(['cold', 'cold', 'cold']);
});

test('login loss drops a warm read in flight and blocks further borrowing', async () => {
    const { s, i, send, refresh, reads, peer, q } = setup();
    await send('first');
    await refresh();
    expect(q().claudeHistory).toHaveLength(2);
    peer.hold = true;
    const done = refresh();
    await vi.waitFor(() => expect(peer.pending).toBeDefined());
    s.tasks.recovery.hold(i);
    peer.pending!();
    await done;
    expect(q().claudeHistory).toEqual([]);
    await refresh();
    expect(reads).toEqual(['cold', 'warm', 'cold', 'warm', 'cold']);
    expect(q().claudeHistory).toEqual([]);
});

test('a changed login directory retires the actual idle wire and its references', async () => {
    const { s, i, root, send, refresh, reads, q } = setup();
    await send('first');
    await refresh();
    expect(q().claudeHistory).toHaveLength(2);
    const changed = structuredClone(s.db.settings);
    changed.islands.find(x => x.id === i.id)!.home = path.join(root, 'replacement');
    s.settings(changed);
    expect(s.idleClaudeForUsage(i.id)).toBeUndefined();
    expect(q()).toBeUndefined();
    await refresh();
    expect(reads).toEqual(['cold', 'warm', 'cold']);
    expect(q().claudeHistory).toEqual([]);
});

test('a newer live event wins while the supplemental control read is pending', async () => {
    const { send, refresh, peer, q } = setup();
    await send('first');
    peer.hold = true;
    const done = refresh();
    await vi.waitFor(() => expect(peer.pending).toBeDefined());
    vi.setSystemTime(start + 15000);
    peer.packet({
        type: 'rate_limit_event',
        session_id: 'chat',
        rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.25 } } },
    });
    peer.pending!();
    await done;
    expect(q()).toMatchObject({
        source: 'claude-event',
        observedAt: start + 15000,
        windows: [{ usedPct: 25 }],
    });
    expect(q().claudeHistory?.some(w => w.source === 'claude-session')).toBe(false);
});

test('typing a new turn preempts the check; late control data is neither an ACK nor raw chat', async () => {
    const { s, id, i, send, refresh, peer, q, raw, reads } = setup();
    await send('first');
    const wire = s.idleClaudeForUsage(i.id)!.wire!;
    peer.hold = true;
    const done = refresh();
    await vi.waitFor(() => expect(peer.pending).toBeDefined());
    await send('hold');
    const ack = vi.fn();
    s.active.get(id)!.accepted = ack;
    peer.pending!();
    await done;
    expect(ack).not.toHaveBeenCalled();
    expect(wire.pending.size).toBe(0);
    expect(wire.dead).toBe(false);
    expect(q().claudeHistory).toEqual([]);
    expect(JSON.stringify(raw.mock.calls)).not.toMatch(/NEVER_STORE|coopland-usage:/);
    await refresh();
    expect(reads).toEqual(['cold', 'warm', 'cold']);
});

test('supplement timeout releases only its pending key, not the live CLI', async () => {
    const { s, i, send, refresh, peer, q, reads, users } = setup();
    await send('first');
    const wire = s.idleClaudeForUsage(i.id)!.wire!;
    const close = vi.spyOn(wire, 'close');
    peer.hold = true;
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(start + 5000);
    const done = Promise.all([refresh(), refresh()]);
    await vi.advanceTimersByTimeAsync(4100);
    await done;
    expect(close).not.toHaveBeenCalled();
    expect(wire.pending.size).toBe(0);
    expect(peer.pending).toBeDefined();
    peer.pending!();
    expect(reads).toEqual(['cold', 'warm']);
    expect(users).toEqual(['first']);
    expect(q()).toMatchObject({ allowed: null, windows: [], claudeQuery: { reason: 'empty' } });
    expect(q().claudeHistory).toEqual([]);
});

test.each(['cold', 'warm'] as const)(
    'login revoked during the %s query: no session readings, no hidden retry, sanitized actionable error',
    async source => {
        const { s, i, send, refresh, peer, q, reads, users, root } = setup();
        await send('first');
        await refresh();
        expect(q().claudeHistory).toHaveLength(2);
        peer.expired = source;
        await Promise.all([refresh(), refresh()]);
        expect(reads).toEqual(['cold', 'warm', 'cold', ...(source === 'warm' ? ['warm'] : [])]);
        expect(s.tasks.recovery.held(i.id)).toBe(true);
        expect(q()).toMatchObject({
            allowed: null,
            windows: [],
            authRequired: true,
            claudeHistory: [],
            claudeQuery: { result: 'failed', reason: 'auth' },
        });
        expect(render(h(UsagePage, { s: s.snapshot() }))).toContain(tr('r7.quotaLogin'));
        expect(fs.readFileSync(path.join(root, 'quota.json'), 'utf8')).not.toContain('NEVER_STORE');
        expect(s.limits.confirmed(i.id, q())).toBe(false);
        expect(users).toEqual(['first']);
    },
);

test('only a user-initiated usage report contributes both recognized meters, not resume permission', async () => {
    const { send, q, reads, raw } = setup();
    await send('/usage');
    expect(reads).toEqual([]);
    const menu = normalizeQuota('fixture', 'claude-usage', sample);
    for (const value of [menu, q()]) {
        expect(value.windows.map(w => [w.id, w.usedPct])).toEqual([
            ['five_hour', 0],
            ['seven_day', 38],
        ]);
        expect(value.allowed).toBeNull();
    }
    expect(JSON.stringify(raw.mock.calls)).not.toContain('NEVER_STORE');
});
