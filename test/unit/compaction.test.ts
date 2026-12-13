import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { type Event, type Provider } from '../../src/shared/types';
import { Store, uuid } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { Normalizer } from '../../src/main/providers/normalize';
import { ledger } from '../../src/shared/ledger';
import { view } from '../../src/renderer/view';

const services: Service[] = [];
afterEach(() => {
    for (const s of services.splice(0)) s.close();
    vi.unstubAllEnvs();
});
function setup(provider: Provider) {
    const root = tempDir(path.resolve('.cache/test/compact-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    const open = () => {
        const service = new Service(new Store(root), () => {});
        services.push(service);
        return service;
    };
    const s = open(),
        db = s.db,
        cfg = structuredClone(db.settings);
    cfg.checkpoints.enabled = false;
    if (provider === 'acp')
        cfg.islands.push({ ...cfg.islands[0], id: uuid(), provider, args: ['acp'], name: 'ACP' });
    s.settings(cfg);
    const island = cfg.islands.find(i => i.provider === provider)!;
    const t = s.thread(s.create(s.project(root), island.id));
    const rows = () => db.logs[t.id] ?? [];
    const send = async (prompt: string) => {
        await s.interactive(t.id, prompt, t.options);
        await vi.waitFor(() => expect(s.active.has(t.id)).toBe(false), { timeout: 8000, interval: 25 });
        expect(
            rows()
                .filter(e => e.kind === 'turn.ended')
                .at(-1)?.data.status,
        ).toBe('completed');
    };
    const outgoing = () =>
        fs
            .readFileSync(db.file('raw', t.id), 'utf8')
            .trim()
            .split('\n')
            .map(l => JSON.parse(l))
            .filter(r => r.dir === 'out')
            .map(r => r.msg);
    const reopen = () => {
        services.pop()!.close();
        return open().snapshot();
    };
    return { s, t, island, rows, send, outgoing, reopen };
}
test('Codex compact attaches the server-created turn, leaves the ledger and pending reports alone', async () => {
    const { t, rows, send, outgoing, reopen } = setup('codex');
    await send('[[fake:compact]]');
    const total = ledger(rows()).total;
    t.workerReports = ['pending report'];
    await send('  /compact  ');
    const rpc = outgoing().filter(m => m.method === 'thread/compact/start');
    expect(rpc).toHaveLength(1);
    expect(rpc[0].params).toEqual({ threadId: t.remote });
    expect(outgoing().filter(m => m.method === 'turn/start')).toHaveLength(1);
    expect(t.workerReports).toEqual(['pending report']);
    const saved = reopen().logs[t.id];
    expect(saved.filter(e => e.kind === 'turn.started')).toHaveLength(2);
    expect(saved.filter(e => e.kind === 'turn.ended')).toHaveLength(2);
    expect(saved.find(e => e.kind === 'compaction')?.data).toMatchObject({
        trigger: 'manual',
        before: 14372,
        after: 17500,
    });
    expect(saved.some(e => e.data.labelMsg?.code === 'activity.compacting')).toBe(true);
    expect(
        view(saved)
            .cards.filter(c => c.kind === 'message' && c.d.role === 'user')
            .at(-1)?.d.text,
    ).toBe('/compact');
    expect(ledger(saved).total).toEqual(total);
    expect(ledger(saved).context).toMatchObject({ used: 17500, size: 258400 });
});
test('Codex /plan sends just its argument in the existing read-only plan mode', async () => {
    const { s, t, send, outgoing, rows } = setup('codex');
    await s.refreshModels(t.island, true);
    await send('/plan  check this [[fake:noask]]');
    expect(outgoing().find(m => m.method === 'turn/start').params).toMatchObject({
        input: [{ text: 'check this [[fake:noask]]' }],
        collaborationMode: { mode: 'plan' },
        sandboxPolicy: { type: 'readOnly' },
    });
    expect(rows().some(e => e.kind === 'plan')).toBe(true);
});
test('malformed and local commands are refused before a turn or steer is recorded', async () => {
    const { s, t, rows } = setup('codex');
    // Unknown commands are not checked: they go to Codex as typed (see slash.test.ts).
    for (const p of ['/clear', '/effort', '/model', '/new', '/permissions', '/plan '])
        await expect(s.interactive(t.id, p, t.options)).rejects.toThrow();
    expect(rows()).toHaveLength(0);
    const turn = s.send(t.id, '[[fake:silent]]', t.options);
    await expect(s.steer(t.id, turn, '/compact')).rejects.toThrow();
    expect(rows().some(e => e.kind === 'steer')).toBe(false);
});
test('Claude init caches skills; a manual boundary owns the synthetic summary, never a user bubble', async () => {
    const { send, t, rows, reopen, outgoing } = setup('claude');
    await send('[[fake:compact]]');
    expect(ledger(rows()).context).toMatchObject({ used: 38087, size: 1000000 });
    await send('/compact ');
    expect(
        outgoing()
            .filter(m => m.type === 'user')
            .at(-1).message.content[0].text,
    ).toBe('/compact ');
    const snapshot = reopen(),
        saved = snapshot.logs[t.id];
    expect(snapshot.slashCommands?.[t.island]).toContainEqual({ name: 'debug', skill: true });
    expect(ledger(saved).context).toMatchObject({ used: 7295, size: 1000000 });
    expect(saved.some(e => e.data.labelMsg?.code === 'activity.compacting')).toBe(true);
    const cards = view(saved).cards;
    expect(cards.filter(c => c.kind === 'message' && c.d.role === 'user')).toHaveLength(2);
    expect(cards.find(c => c.kind === 'compaction')?.d).toMatchObject({
        trigger: 'manual',
        before: 38091,
        after: 7295,
        summary: expect.stringContaining('Primary Request'),
    });
    expect(JSON.stringify(cards)).not.toContain('local-command-stdout');
});
test('ACP learns descriptions even at session creation and restores them only on that island', async () => {
    const { send, t, reopen, outgoing } = setup('acp');
    await send('/goal  keep spaces');
    const snapshot = reopen();
    expect(snapshot.slashCommands?.[t.island]).toContainEqual({
        name: 'goal',
        description: expect.stringContaining('Run until'),
    });
    expect(Object.keys(snapshot.slashCommands!)).toEqual([t.island]);
    expect(outgoing().find(m => m.method === 'session/prompt').params.prompt[0].text).toBe(
        '/goal  keep spaces',
    );
});
test.each(['claude', 'codex'] as const)(
    '%s auto-compacts inside an ordinary fake turn, without a tool card',
    async provider => {
        const { send, rows, outgoing } = setup(provider);
        await send('[[fake:auto-compact]]');
        const cards = view(rows()).cards;
        expect(cards.filter(c => c.kind === 'compaction')).toHaveLength(1);
        expect(cards.find(c => c.kind === 'compaction')?.d).toMatchObject(
            provider === 'codex'
                ? { trigger: 'auto', before: 14372, after: 17500 }
                : {
                      trigger: 'auto',
                      before: 38091,
                      after: 7295,
                      summary: expect.stringContaining('Primary Request'),
                  },
        );
        expect(cards.filter(c => c.kind === 'message' && c.d.role === 'user')).toHaveLength(1);
        expect(cards.some(c => c.kind === 'tool')).toBe(false);
        expect(ledger(rows()).context.used).toBe(provider === 'codex' ? 17500 : 7295);
        expect(rows().filter(e => e.kind === 'turn.started')).toHaveLength(1);
        expect(outgoing().some(m => m.method === 'thread/compact/start')).toBe(false);
    },
);
test('Claude picks the main model window, not a child, and a failed compact does not make a divider', () => {
    const rows: Event[] = [];
    const n = new Normalizer(
        (kind, data) => rows.push({ kind, data, at: 0, seq: rows.length, threadId: 'c', turnId: 't' }),
        'i',
    );
    n.claude({ type: 'system', subtype: 'init', model: 'main' });
    n.claude({
        type: 'stream_event',
        event: { type: 'message_start', message: { id: 'a', usage: { input_tokens: 82 } } },
    });
    n.claude({ type: 'system', subtype: 'status', status: 'compacting' });
    n.claude({ type: 'system', subtype: 'status', status: null, compact_result: 'failed' });
    expect(rows.filter(e => e.kind === 'activity').at(-1)?.data.labelMsg.code).toBe(
        'provider.waitingForResponse',
    );
    n.claude({
        type: 'result',
        subtype: 'success',
        modelUsage: { child: { contextWindow: 200 }, main: { contextWindow: 100 } },
    });
    expect(ledger(rows).context).toMatchObject({ used: 82, size: 100 });
    expect(rows.some(e => e.kind === 'compaction')).toBe(false);
});
