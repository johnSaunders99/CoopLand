import { expect, test } from 'vitest';
import { commandsFor, matchCommands, slashAction, contextHint } from '../../src/shared/slash';
import { ledger } from '../../src/shared/ledger';
import { fields, msg } from '../../src/shared/i18n';
import { threadWatch, watch } from '../../src/shared/watch';
import { Activity } from '../../src/shared/activity';
import { pose } from '../../src/shared/pose';
import { type Event, type Island, type Snapshot, type Thread } from '../../src/shared/types';

const event = (kind: Event['kind'], at: number, data: Event['data'] = {}): Event => ({
    threadId: 'c',
    turnId: 't',
    kind,
    seq: at + 1,
    at,
    data,
});

test('slash matches only the first word, prefix first, stable order and case-insensitive highlight', () => {
    const list = ['preCommit', 'compact', 'CoDe', 'recount', 'debug'].map(name => ({ name }));
    const matches = (value: string, cursor = value.length) =>
        matchCommands(list, value, cursor).map(c => [c.name, c.at]);
    expect(matches('/Co')).toEqual([
        ['compact', 0],
        ['CoDe', 0],
        ['preCommit', 3],
        ['recount', 2],
    ]);
    expect(matches('/')).toHaveLength(5);
    for (const v of [' /co', '/co ', '/co\nmore', 'x/co', '/zzz']) expect(matches(v)).toEqual([]);
    expect(matches('/co', 0)).toEqual([]);
});
test('island commands: built-in lists until the island reports its own; plan only with a listed mode', () => {
    const s: Pick<Snapshot, 'codexModes' | 'slashCommands'> = {};
    const island = { id: 'a', name: 'Agent', provider: 'acp' } as Island;
    expect(commandsFor(s, island)).toEqual({ items: [{ name: 'compact' }], pending: true, agent: 'Agent' });
    expect(commandsFor(s, { ...island, preset: 'dsh' }).pending).toBe(false);
    const agy = commandsFor(s, { ...island, preset: 'antigravity' });
    expect(agy.pending).toBe(true);
    expect(agy.items.map(c => c.name)).toEqual(['plan', 'goal', 'compact', 'browser', 'schedule']);
    const claude = commandsFor(s, { ...island, provider: 'claude' });
    expect(claude.pending).toBe(true);
    expect(claude.items.map(c => c.name)).toEqual(
        expect.arrayContaining(['compact', 'context', 'init', 'goal', 'review']),
    );
    s.slashCommands = { a: [] };
    expect(commandsFor(s, island)).toEqual({ items: [], pending: false, agent: 'Agent' });
    expect(commandsFor(s, { ...island, provider: 'claude' }).items).toEqual([]);
    island.provider = 'codex';
    const codex = () => commandsFor(s, island).items.map(c => c.name);
    expect(codex()).toEqual(expect.arrayContaining(['compact', 'goal', 'review', 'init', 'diff', 'status']));
    expect(codex()).not.toContain('plan');
    expect(commandsFor(s, island).pending).toBe(false);
    s.codexModes = { a: ['plan'] };
    expect(codex()).toContain('plan');
});
test('slash routes local controls and never rewrites a provider command as a Codex command', () => {
    expect(slashAction('claude', '/model')).toMatchObject({ kind: 'options' });
    expect(slashAction('acp', '/effort high')).toMatchObject({ kind: 'options' });
    expect(slashAction('codex', '/clear')).toMatchObject({ kind: 'clear' });
    expect(slashAction('codex', '/new')).toMatchObject({ kind: 'clear' });
    expect(slashAction('codex', '/permissions')).toMatchObject({ kind: 'options' });
    expect(slashAction('codex', ' /compact   ')).toMatchObject({ kind: 'compact' });
    expect(slashAction('codex', '/plan ').kind).toBe('error');
    // Not checked: anything else goes to Codex's model as typed.
    for (const s of ['/compact extra', '/goal ship it', '/review', '/unknown'])
        expect(slashAction('codex', s)).toEqual({ kind: 'passthrough' });
    expect(slashAction('codex', '/plan do this', [])).toEqual({ kind: 'passthrough' });
    expect(slashAction('codex', '/plan  do this\nnext', ['plan'])).toEqual({
        kind: 'plan',
        text: 'do this\nnext',
    });
    expect(slashAction('claude', '/compact with notes')).toEqual({ kind: 'passthrough' });
    expect(slashAction('acp', '/custom')).toEqual({ kind: 'passthrough' });
    expect(slashAction('codex', 'explain /compact')).toEqual({ kind: 'message' });
});
test('compacting counts as progress for 15 minutes, not forever, and yields to explicit waits', () => {
    const rows = [
        event('turn.started', 0),
        event('activity', 300, fields('label', msg('activity.compacting'))),
    ];
    const check = (now: number, alive = true) => watch(rows, now, 100, alive, { effort: 'low' });
    expect(check(1799)).toMatchObject({ state: 'running', code: 'activity.compacting' });
    expect(check(1801).state).toBe('stuck');
    expect(check(400, false).state).toBe('failed');
    const s = {
        logs: { c: rows },
        settings: { language: 'zh-TW', islands: [] },
        minuteMs: 100,
        waits: {},
    } as unknown as Snapshot;
    expect(threadWatch(s, { id: 'c', options: {} } as Thread, 500)).toMatchObject({ short: '壓縮中' });
    rows.push(event('approval.requested', 520, { id: 'a', title: 'read' }));
    expect(check(650).state).toBe('approval');
    rows.push(event('approval.resolved', 660, { id: 'a' }), event('compaction', 700, { trigger: 'auto' }));
    expect(check(810).state).toBe('quiet');
    expect(check(910).state).toBe('stuck');
});
test('interleaved stream deltas do not end the compacting activity before the boundary', () => {
    const a = new Activity();
    a.apply('turn.started', {});
    a.apply('activity', fields('label', msg('activity.compacting')));
    for (const kind of ['reasoning.delta', 'message.delta'] as const)
        expect(a.apply(kind, {})).toEqual(msg('activity.compacting'));
    expect(a.apply('compaction', { trigger: 'auto' })).toEqual(msg('provider.waitingForResponse'));
    expect(a.apply('message.delta', {})).toEqual(msg('activity.replying'));
});
test('a quiet island rechecks a long compaction when the 15-minute grace expires', () => {
    const s = {
        logs: {
            c: [
                event('turn.started', 0),
                event('activity', 300, fields('label', msg('activity.compacting'))),
            ],
        },
        settings: { language: 'zh-TW', islands: [{ id: 'isle', quietMinutes: { low: 2 } }] },
        waits: {},
        minuteMs: 100,
    } as unknown as Snapshot;
    const t = { id: 'c', island: 'isle', options: { effort: 'low' } } as Thread;
    const p = pose(s, t, 1000, 0);
    expect(p.next).toBe(1801);
    expect(pose(s, t, p.next, 0).anim).toBe('confused');
});
test('context thresholds use raw ratios, hide during turns and reset dismissal only at a boundary', () => {
    const rows: Event[] = [];
    const hint = (used: number, size?: number, dismissed?: number, busy = false) => {
        rows.push(event('context', rows.length, { used, size }));
        return contextHint(ledger(rows).context, busy, dismissed);
    };
    expect(hint(800)).toEqual({ suggest: false });
    expect(hint(800, 0)).toEqual({ suggest: false });
    expect(hint(699, 1000)).toEqual({ suggest: false });
    expect(hint(700, 1000)).toEqual({ percent: 70, suggest: false });
    expect(hint(799, 1000).suggest).toBe(false);
    expect(hint(800, 1000)).toEqual({ percent: 80, suggest: true });
    expect(hint(820, 1000, undefined, true)).toEqual({ percent: 82, suggest: false });
    expect(hint(880, 1000, 0).suggest).toBe(false);
    rows.push(event('compaction', rows.length, { trigger: 'auto', after: 200 }));
    expect(ledger(rows).context.used).toBe(200);
    expect(hint(820, 1000, 0).suggest).toBe(true);
    rows.push(event('compaction', rows.length, { trigger: 'manual' }));
    expect(ledger(rows).ctx).toBe('');
    expect(contextHint(ledger(rows).context, false).suggest).toBe(false);
});
