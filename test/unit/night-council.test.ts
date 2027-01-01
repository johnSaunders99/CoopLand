import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { CouncilGrants } from '../../src/main/council-store';
import { callCouncilTool, type CouncilCaller } from '../../src/main/council-tools';
import { tools as mcpTools } from '../../src/main/collab-mcp';
import type { Entry } from '../../src/shared/council';
import {
    checkCouncilArgs,
    councilCovers,
    councilToolAccess,
    councilTools,
    reviewTally,
    type CouncilAsk,
    type CouncilGrant,
} from '../../src/shared/council-tools';
import { tempDir } from '../fixtures/temp-dir';

// 150-TABLE: MCP access to the formal council. Fake providers and isolated data only.
const services = new Set<Service>();
afterEach(() => {
    for (const s of services) if (!s.closing) s.close();
    services.clear();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});
function open(root: string) {
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    const s = new Service(db, () => {});
    services.add(s);
    return s;
}
// Holds each seat turn until the test settles it. lateStop ignores a stop, like a reply in flight.
function block(s: Service, id: string, lateStop = false) {
    s.pool.set(id, {
        async send() {},
        async stop(r) {
            if (!lateStop) r.n.end('interrupted');
        },
        close() {},
    });
}
function setup(fake = false) {
    const root = tempDir(path.resolve('.cache/test/night-council-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    vi.stubEnv('COOPLAND_FAKE', '1');
    const s = open(root);
    const [codex, claude] = s.db.settings.islands;
    const project = s.project(root);
    const origin = s.create(project, codex.id);
    if (!fake) block(s, codex.id);
    return { root, s, origin, project, codex, claude };
}
const write: CouncilCaller = { access: 'write' };
const call = (s: Service, thread: string, name: string, args: unknown, caller = write) =>
    callCouncilTool(s, s.thread(thread), name, args, caller) as Promise<any>;
const grant = (s: Service, origin: string, islands: string[], extra: Record<string, unknown> = {}) =>
    s.council.command({
        op: 'preauthorize',
        origin,
        islands,
        rounds: 1,
        cap: 5000,
        minutes: 30,
        ...extra,
    } as any) as Promise<string>;
const ask = (islands: string[], extra: Record<string, unknown> = {}) => ({
    question: 'Should the retry be idempotent?',
    seats: islands.map(island => ({ island })),
    rounds: 1,
    ...extra,
});
async function settle(s: Service, e: Entry, ok = true, usage = true) {
    const r = s.active.get(e.thread)!;
    r.n.emit('message.done', { id: 'answer', role: 'assistant', text: 'Raw answer without JSON' });
    if (usage) {
        r.n.known.add('input');
        r.n.set({ ...r.n.counts, input: 1200 });
    }
    r.n.end(ok ? 'completed' : 'interrupted');
    await Promise.resolve();
}
const file = (root: string) => path.join(root, 'council-mcp.json');
const read = (root: string) => (fs.existsSync(file(root)) ? fs.readFileSync(file(root), 'utf8') : undefined);

test('schemas: seven closed tools, no name clash, access classes and unknown fields rejected', () => {
    expect(councilTools.map(t => t.name)).toEqual([
        'coopland_council_preview',
        'coopland_council_start',
        'coopland_council_status',
        'coopland_council_result',
        'coopland_council_retry',
        'coopland_council_stop',
        'coopland_council_handback',
    ]);
    const existing = new Set(mcpTools.map(t => t.name));
    expect(councilTools.some(t => existing.has(t.name))).toBe(false);
    // Same dialect as collab-mcp validate(): closed objects, bounded integers and arrays.
    const walk = (p: any): void => {
        if (p.type === 'object') {
            expect(p.additionalProperties).toBe(false);
            expect(Array.isArray(p.required)).toBe(true);
            Object.values(p.properties).forEach(walk);
        } else if (p.type === 'array') {
            expect(Number.isInteger(p.maxItems)).toBe(true);
            walk(p.items);
        } else if (p.type === 'integer') {
            expect(Number.isFinite(p.minimum) && Number.isFinite(p.maximum)).toBe(true);
        } else expect(p.type).toBe('string');
    };
    for (const t of councilTools) walk(t.inputSchema);
    expect(councilTools.map(t => councilToolAccess(t.name))).toEqual([
        'read',
        'convene',
        'read',
        'read',
        'convene',
        'origin',
        'read',
    ]);
    expect(councilToolAccess('coopland_start_worker')).toBeUndefined();
    const island = uuid();
    const ok = { requestId: 'r1', ...ask([island, island]) };
    expect(() => checkCouncilArgs('coopland_council_start', ok)).not.toThrow();
    for (const [patch, field] of [
        [{ approved: true }, 'approved'],
        [{ attachments: { files: [], images: [] } }, 'attachments'],
        [{ history: true }, 'history'],
        [{ textOnly: [island] }, 'textOnly'],
        [{ seats: [{ island }] }, 'seats'],
        [{ seats: [1, 2, 3, 4].map(() => ({ island })) }, 'seats'],
        [{ seats: [{ island, permission: 'full' }, { island }] }, 'seats'],
        [{ rounds: 3 }, 'rounds'],
        [{ cap: 999 }, 'cap'],
        [{ question: ' ' }, 'question'],
    ] as const)
        expect(() => checkCouncilArgs('coopland_council_start', { ...ok, ...patch })).toThrow(
            'invalid_argument: ' + field,
        );
    expect(() => checkCouncilArgs('coopland_council_start', ask([island, island]))).toThrow(
        'invalid_argument: requestId',
    );
});

test('grant coverage is pure and never widened by the request', () => {
    const now = 1_000_000;
    const [origin, a, b, acp] = [uuid(), uuid(), uuid(), uuid()];
    const g: CouncilGrant = {
        id: uuid(),
        source: 'local',
        origin,
        islands: [a, b, acp],
        textOnly: [acp],
        rounds: 1,
        cap: 5000,
        uses: 1,
        councils: [],
        createdAt: now - 1000,
        expiresAt: now + 60000,
    };
    const req: CouncilAsk = { origin, islands: [a, b], acp: [], rounds: 1, cap: 5000 };
    expect(councilCovers(g, req, now)).toEqual({ ok: true });
    const miss = (x: Partial<CouncilGrant>, r: Partial<typeof req> = {}, at = now, retry = false) =>
        councilCovers({ ...g, ...x }, { ...req, ...r }, at, retry);
    expect(councilCovers(undefined, req, now)).toEqual({ ok: false, miss: 'none' });
    expect(miss({}, { origin: uuid() })).toEqual({ ok: false, miss: 'origin' });
    expect(miss({ revokedAt: now })).toEqual({ ok: false, miss: 'revoked' });
    expect(miss({}, {}, now + 60000)).toEqual({ ok: false, miss: 'expired' });
    expect(miss({ councils: [uuid()] })).toEqual({ ok: false, miss: 'used' });
    expect(miss({ councils: [uuid()] }, {}, now, true)).toEqual({ ok: true });
    expect(miss({}, { islands: [a, uuid()] })).toEqual({ ok: false, miss: 'island' });
    expect(miss({ textOnly: [] }, { islands: [a, acp], acp: [acp] })).toEqual({
        ok: false,
        miss: 'text_only',
    });
    expect(miss({}, { rounds: 2 })).toEqual({ ok: false, miss: 'rounds' });
    expect(miss({}, { cap: 5001 })).toEqual({ ok: false, miss: 'cap' });
    expect(
        reviewTally([
            { by: 0, recommend: 1 },
            { by: 1, recommend: 0 },
        ]),
    ).toMatchObject({
        leading: null,
        split: true,
        unanimous: false,
    });
    expect(
        reviewTally([
            { by: 0, recommend: 2 },
            { by: 1, recommend: 2 },
            { by: 2, recommend: 0 },
        ]),
    ).toMatchObject({ leading: 'C', votes: 2, of: 3, split: true, unanimous: false });
});

test('preview and dispatch share concrete effort evidence and never quote an unavailable tier', async () => {
    const { s, origin, codex, claude } = setup();
    const seat = { island: codex.id, model: 'same', effort: 'high' };
    const args = ask([], { seats: [seat, { ...seat, island: claude.id }] });
    const preview = () => call(s, origin, 'council_preview', args);
    const row = { model: 'same', default: false, efforts: ['low', 'high'] };
    s.models[claude.id] = [row];
    for (const effort of row.efforts)
        for (const island of [codex.id, claude.id])
            for (const n of [1, 2, 3])
                s.db.removedUsage.push({
                    thread: island,
                    turn: effort + n,
                    island,
                    provider: s.island(island).provider,
                    model: row.model,
                    effort,
                    kind: 'chat',
                    project: s.thread(origin).project,
                    status: 'completed',
                    unreported: false,
                    startedAt: n,
                    endedAt: n + 1,
                    counts: { input: 10 },
                });
    const unavailable = async () => {
        const view = await preview();
        expect(view.seats[0]).toMatchObject({ issues: ['seat_options'], effort: '', reviewEffort: '' });
        expect(view.seats[1]).toMatchObject({ issues: [], effort: 'high', reviewEffort: 'low' });
        expect(view.estimate).toEqual({
            turnsPerRound: 4,
            tokensPerRound: null,
            knownTokens: 20,
            unknown: true,
        });
        expect(s.council.options(seat, true).effort).toBe('');
        expect(() => s.council.options(seat, false)).toThrow();
    };
    await unavailable();
    s.models[codex.id] = [row];
    expect((await preview()).estimate).toEqual({
        turnsPerRound: 4,
        tokensPerRound: 40,
        knownTokens: 40,
        unknown: false,
    });
    expect(s.council.options(seat, true).effort).toBe('low');
    s.modelStatus[codex.id] = { at: 1 };
    await unavailable();
    expect(s.active.size).toBe(0);
    expect(s.council.items).toHaveLength(0);
});

test('fake Codex and Claude: preview has no side effects, peer review keeps the split, handback decides nothing', async () => {
    const { s, root, origin, codex, claude } = setup(true);
    const id = await grant(s, origin, [codex.id, claude.id], { cap: 100000000 });
    const before = { threads: s.db.state.threads.length, file: read(root), logs: s.db.logs[origin]?.length };
    const args = ask([codex.id, claude.id], { synthesis: { island: codex.id } });
    const preview = await call(s, origin, 'council_preview', args);
    expect(preview).toMatchObject({
        state: 'proposed',
        started: false,
        covered: true,
        grant: { grant: id, state: 'active', usesLeft: 1, cap: 100000000, source: 'local' },
        sends: { question: true, history: false, images: false, files: false },
        approved: false,
        issues: [],
    });
    expect(preview.seats.map((x: any) => [x.seat, x.provider, x.mode, x.mcp, x.images])).toEqual([
        ['A', 'codex', 'readonly', false, false],
        ['B', 'claude', 'readonly', false, false],
        ['S', 'codex', 'readonly', false, false],
    ]);
    expect(preview.estimate).toMatchObject({ turnsPerRound: 5, unknown: true, tokensPerRound: null });
    expect({ threads: s.db.state.threads.length, file: read(root), logs: s.db.logs[origin]?.length }).toEqual(
        before,
    );
    expect(s.council.items).toHaveLength(0);

    const started = await call(s, origin, 'council_start', { requestId: 'cross-1', ...args });
    expect(started).toMatchObject({
        state: 'started',
        started: true,
        resent: false,
        grant: id,
        approved: false,
    });
    const c = s.council.items[0];
    expect(c).toMatchObject({ id: started.council, mode: 'council', origin, cap: 100000000 });
    expect(c.attachments).toBeUndefined();
    expect(c.textOnly).toBeUndefined();
    await vi.waitFor(() => expect(c.phase).toBe('deciding'), { timeout: 20000 });
    for (const e of c.entries) {
        const t = s.thread(e.thread);
        expect(t).toMatchObject({ workerAccess: 'read', options: { permission: 'read' } });
        expect(s.collab.endpoint(t.id)).toBeUndefined();
        expect(s.active.get(e.thread)).toBeUndefined();
    }
    const status = await call(s, origin, 'council_status', { council: c.id });
    expect(status).toMatchObject({
        phase: 'deciding',
        waitingFor: 'user',
        decision: null,
        approved: false,
        taskDispatched: false,
        seats: [
            { seat: 'A', draft: 'completed', review: 'completed' },
            { seat: 'B', draft: 'completed', review: 'completed' },
        ],
        synthesis: { status: 'completed' },
    });

    const result = await call(s, origin, 'council_result', { council: c.id });
    expect(result.blind).toBe(false);
    expect(result.seats[0].draft.source).toContain(codex.name);
    expect(result.seats[1].draft.source).toContain(claude.name);
    expect(result.seats.map((x: any) => x.draft.proposal.summary)).toEqual([
        expect.stringContaining('Proposal from fixture'),
        expect.stringContaining('Proposal from fixture'),
    ]);
    // Each reviewer saw only the other proposal as its local "A"; scores map back to global letters.
    expect(result.seats.map((x: any) => [x.review.recommend, x.review.scores[0].proposal])).toEqual([
        ['B', 'B'],
        ['A', 'A'],
    ]);
    expect(result.consensus).toMatchObject({ leading: null, split: true, meaning: 'advice_only' });
    expect(result.disagreements.synthesis).toEqual(['Retry policy']);
    expect(result.disagreements.objections).toHaveLength(2);
    expect(result.synthesis.parsed.summary).toBe('Combined fixture proposal');
    expect(result).toMatchObject({ approved: false, decision: null, decidedBy: 'user' });

    const version = result.version;
    await expect(
        call(s, origin, 'council_handback', { council: c.id, round: 1, version: version + 'x' }),
    ).rejects.toThrow('stale_version');
    const back = await call(s, origin, 'council_handback', { council: c.id, round: 1, version });
    expect(back).toMatchObject({ written: false, taskCreated: false, approved: false, decision: null });
    expect(back.draft).toContain('Combined fixture proposal');
    expect(back.draft.split('\n')[0]).toMatch(/^\[.* · #1\]$/);
    expect(back.handoff).toMatchObject({ id: c.id, round: 1 });
    expect(back.handoff.citations.length).toBeGreaterThan(3);
    const one = await call(s, origin, 'council_handback', { council: c.id, round: 1, version, seat: 0 });
    expect(one.sources).toHaveLength(1);
    expect(one.draft).not.toContain('Combined fixture proposal');
    // Handback writes nothing: same phase, no decision, no task, no message in the original chat.
    expect(c.phase).toBe('deciding');
    expect(c.decision).toBeUndefined();
    expect(s.db.state.tasks).toHaveLength(0);
    expect(s.db.logs[origin]?.length).toBe(before.logs);
    // A finished result waits for the user; the agent cannot discard it.
    await expect(call(s, origin, 'council_stop', { council: c.id })).rejects.toThrow('not_running');
    await s.council.command({ op: 'adopt', id: c.id, seat: -1 });
    expect(await call(s, origin, 'council_status', { council: c.id })).toMatchObject({
        decision: { seat: 'S', by: 'user' },
        approved: false,
        taskDispatched: false,
    });
}, 30000);

test('without a covering grant start only previews; identity, turn and limits are checked on every call', async () => {
    const { s, root, origin, project, codex, claude } = setup();
    const other = s.create(project, codex.id);
    const args = ask([codex.id, codex.id]);
    const none = await call(s, origin, 'council_start', { requestId: 'r1', ...args });
    expect(none).toMatchObject({ state: 'needs_user_grant', started: false, miss: 'none' });
    expect(none.preview.covered).toBe(false);
    expect(s.council.items).toHaveLength(0);
    expect(read(root)).toBeUndefined();

    // Grants come only from the local command, and only for what a seat can use.
    for (const bad of [
        { islands: [codex.id], cap: null },
        { islands: [codex.id], minutes: 0 },
        { islands: [codex.id], minutes: 1441 },
        { islands: [codex.id], uses: 6 },
        { islands: [codex.id], textOnly: [codex.id] },
        { islands: [codex.id], approve: true },
        { islands: [] },
    ])
        await expect(grant(s, origin, bad.islands, bad)).rejects.toThrow();
    const id = await grant(s, origin, [codex.id]);
    expect(JSON.parse(read(root)!).grants).toHaveLength(1);

    // Another chat cannot use this grant or see its councils.
    expect((await call(s, other, 'council_start', { requestId: 'r1', ...args })).miss).toBe('none');
    expect((await call(s, origin, 'council_preview', { ...args, grant: uuid() })).miss).toBe('none');
    for (const [patch, miss] of [
        [{ seats: [{ island: codex.id }, { island: claude.id }] }, 'island'],
        [{ rounds: 2 }, 'rounds'],
        [{ cap: 5001 }, 'cap'],
    ] as const)
        expect((await call(s, origin, 'council_preview', { ...args, ...patch })).miss).toBe(miss);
    await expect(
        call(s, origin, 'council_start', { requestId: 'r2', ...args }, { access: 'read' }),
    ).rejects.toThrow('read_only_turn');
    await expect(
        call(s, origin, 'council_start', { requestId: 'r2', ...args }, { access: 'status' }),
    ).rejects.toThrow('status_only');
    await expect(
        call(s, origin, 'council_start', {
            requestId: 'r2',
            ...args,
            question: 'Use key sk-abcdefghijklmnopqrstuvwxyz0123',
        }),
    ).rejects.toThrow('sensitive_text');
    const held = vi.spyOn(s.limits, 'executionHeld').mockReturnValue(true);
    await expect(call(s, origin, 'council_start', { requestId: 'r2', ...args })).rejects.toThrow(
        'quota_held',
    );
    held.mockRestore();
    const slots = vi.spyOn(s.collab, 'freeSlots').mockReturnValue(0);
    await expect(call(s, origin, 'council_start', { requestId: 'r2', ...args })).rejects.toThrow('no_slots');
    slots.mockRestore();
    expect(s.council.items).toHaveLength(0);
    expect(s.council.grants.grants[0].councils).toEqual([]);
    expect(s.council.grants.requests).toEqual([]);

    const started = await call(s, origin, 'council_start', { requestId: 'r2', ...args });
    expect(started).toMatchObject({ started: true, grant: id });
    const c = s.council.items[0];
    expect(c.cap).toBe(5000);
    expect(s.active.size).toBe(2);
    // Resend: same receipt, no second council. Same ID with other content is refused.
    const again = await call(s, origin, 'council_start', { requestId: 'r2', ...args });
    expect(again).toMatchObject({ resent: true, council: c.id });
    await expect(
        call(s, origin, 'council_start', { requestId: 'r2', ...args, question: 'Something else?' }),
    ).rejects.toThrow('request_reused');
    expect(s.council.items).toHaveLength(1);
    expect(s.active.size).toBe(2);
    // One use only; a running council also blocks a second one in this chat.
    expect((await call(s, origin, 'council_start', { requestId: 'r3', ...args })).miss).toBe('used');
    const seat = s.thread(c.entries[0].thread);
    await expect(callCouncilTool(s, seat, 'council_status', {}, write)).rejects.toThrow('caller_not_allowed');
    await expect(call(s, other, 'council_status', { council: c.id })).rejects.toThrow('council_not_found');
    expect(await call(s, other, 'council_status', {})).toMatchObject({ grants: [], councils: [] });
    // While seats run, results are not attributed or quoted.
    const blind = await call(s, origin, 'council_result', { council: c.id });
    expect(blind.blind).toBe(true);
    expect(blind.seats[0].draft).toEqual({ status: 'running', late: false, tokens: null, proposal: null });
    await expect(
        call(s, origin, 'council_handback', { council: c.id, round: 1, version: 'x' }),
    ).rejects.toThrow('not_ready');
    await expect(call(s, origin, 'council_stop', { council: c.id }, { access: 'status' })).rejects.toThrow(
        'status_only',
    );
    // Revoking stops new work, not the user's ability to stop what runs.
    await s.council.command({ op: 'revoke', grant: id });
    expect((await call(s, origin, 'council_preview', args)).miss).toBe('revoked');
    expect(await call(s, origin, 'council_stop', { council: c.id }, { access: 'read' })).toMatchObject({
        state: 'stopped',
        changed: true,
    });
    expect(s.active.size).toBe(0);
    s.settings({ ...s.db.settings, collab: { ...s.collab.cfg, enabled: false } });
    await expect(call(s, origin, 'council_status', {})).rejects.toThrow('collaboration_off');
});

test('a council started in the window is not reachable through MCP', async () => {
    const { s, origin, codex } = setup();
    await grant(s, origin, [codex.id]);
    const id = (await s.council.command({
        op: 'start',
        setup: {
            origin,
            question: 'Window council',
            seats: [0, 1].map(() => ({ island: codex.id, model: '', effort: '' })),
            rounds: 1,
        },
    })) as string;
    await expect(call(s, origin, 'council_status', { council: id })).rejects.toThrow('council_not_found');
    await expect(call(s, origin, 'council_result', { council: id })).rejects.toThrow('council_not_found');
    await expect(call(s, origin, 'council_stop', { council: id })).rejects.toThrow('council_not_found');
    expect((await call(s, origin, 'council_status', {})).councils).toEqual([]);
    await s.council.command({ op: 'stop', id });
});

test('one failed seat: partial results stay readable, retry re-runs only that seat at the exact version', async () => {
    const { s, origin, codex } = setup();
    const id = await grant(s, origin, [codex.id], { cap: 50000 });
    const { council } = await call(s, origin, 'council_start', {
        requestId: 's1',
        ...ask([codex.id, codex.id]),
    });
    const c = s.council.items[0];
    await settle(s, c.entries[0]);
    await settle(s, c.entries[1], false, false);
    expect(c).toMatchObject({ phase: 'paused', pausedFor: 'interrupted' });
    const status = await call(s, origin, 'council_status', { council });
    expect(status).toMatchObject({
        waitingFor: 'retry_or_user',
        seats: [{ draft: 'completed' }, { draft: 'failed' }],
    });
    const partial = await call(s, origin, 'council_result', { council });
    expect(partial.blind).toBe(false);
    expect(partial.seats[0].draft).toMatchObject({
        status: 'completed',
        text: 'Raw answer without JSON',
        tokens: 1200,
        proposal: null,
    });
    expect(partial.seats[1].draft).toEqual({ status: 'failed', late: false, tokens: null, proposal: null });
    expect(partial.usage).toMatchObject({ reportedTokens: 1200, unknownTurns: 1, cap: 50000 });
    await expect(
        call(s, origin, 'council_handback', { council, round: 1, version: status.version }),
    ).rejects.toThrow('not_ready');
    const retry = { requestId: 'retry-1', council, version: status.version };
    await expect(
        call(s, origin, 'council_retry', { ...retry, version: '1.0.0.0.paused.interrupted.' }),
    ).rejects.toThrow('stale_version');
    await expect(call(s, origin, 'council_retry', { ...retry, cap: 50001 })).rejects.toThrow('grant_cap');
    await expect(call(s, origin, 'council_retry', retry, { access: 'read' })).rejects.toThrow(
        'read_only_turn',
    );
    expect(await call(s, origin, 'council_retry', retry)).toMatchObject({ state: 'retried', resent: false });
    expect(c.entries).toHaveLength(3);
    expect(c.entries[2]).toMatchObject({ seat: 1, step: 'draft', status: 'running' });
    expect(s.active.size).toBe(1);
    // The identical request reads its outcome; it never re-runs the seat.
    expect(await call(s, origin, 'council_retry', retry)).toMatchObject({ resent: true });
    await expect(call(s, origin, 'council_retry', { ...retry, cap: 40000 })).rejects.toThrow(
        'request_reused',
    );
    expect(c.entries).toHaveLength(3);
    await settle(s, c.entries[2]);
    expect(c.phase).toBe('reviewing');
    await expect(
        call(s, origin, 'council_retry', { requestId: 'retry-2', council, version: status.version }),
    ).rejects.toThrow('not_paused');
    expect(s.council.grants.grants.find(g => g.id === id)?.councils).toEqual([council]);
    await call(s, origin, 'council_stop', { council });
});

test('unknown usage is reported as null, never as zero', async () => {
    const { s, origin, codex } = setup();
    await grant(s, origin, [codex.id]);
    const { council } = await call(s, origin, 'council_start', {
        requestId: 'u1',
        ...ask([codex.id, codex.id]),
    });
    const c = s.council.items[0];
    await settle(s, c.entries[0], true, true);
    await settle(s, c.entries[1], true, false);
    expect(c.phase).toBe('reviewing');
    expect(c.entries[1].tokens).toBe(0);
    const r = await call(s, origin, 'council_status', { council });
    expect(r.usage).toEqual({
        reportedTokens: 1200,
        unknownTurns: 1,
        runningTurns: 2,
        cap: 5000,
        capCounts: 'reported_tokens',
    });
    await call(s, origin, 'council_stop', { council });
    const after = await call(s, origin, 'council_result', { council });
    expect(after.seats.map((x: any) => x.draft.tokens)).toEqual([1200, null]);
});

test('cancel: a late reply is recorded but not used, and nothing else starts', async () => {
    const { s, origin, codex } = setup();
    block(s, codex.id, true);
    await grant(s, origin, [codex.id]);
    const { council } = await call(s, origin, 'council_start', {
        requestId: 'c1',
        ...ask([codex.id, codex.id]),
    });
    const c = s.council.items[0];
    await settle(s, c.entries[0]);
    expect(await call(s, origin, 'council_stop', { council })).toMatchObject({
        state: 'stopped',
        changed: true,
    });
    expect(c.phase).toBe('stopped');
    // The provider ignored the stop and answers afterwards.
    expect(s.active.has(c.entries[1].thread)).toBe(true);
    await settle(s, c.entries[1]);
    await vi.waitFor(() => expect(s.active.size).toBe(0));
    expect(c.phase).toBe('stopped');
    expect(c.entries).toHaveLength(2);
    expect(c.entries[1]).toMatchObject({ status: 'failed', tokens: 1200 });
    const r = await call(s, origin, 'council_result', { council });
    expect(r.seats[1].draft).toEqual({ status: 'failed', late: true, tokens: 1200, proposal: null });
    expect(r.seats[0].draft).toMatchObject({ status: 'completed', late: false });
    expect(r.usage).toMatchObject({ reportedTokens: 2400, unknownTurns: 0 });
    expect(await call(s, origin, 'council_stop', { council })).toMatchObject({ changed: false });
    await expect(
        call(s, origin, 'council_handback', { council, round: 1, version: r.version }),
    ).rejects.toThrow('not_ready');
    await expect(
        call(s, origin, 'council_retry', { requestId: 'c2', council, version: r.version }),
    ).rejects.toThrow('not_paused');
});

test('restart: grants and receipts survive, nothing runs by itself, a resend returns the same council', async () => {
    const { s, root, origin, codex } = setup();
    const id = await grant(s, origin, [codex.id]);
    const args = { requestId: 'boot-1', ...ask([codex.id, codex.id]) };
    const { council } = await call(s, origin, 'council_start', args);
    await settle(s, s.council.items[0].entries[0]);
    s.close();
    services.delete(s);
    const next = open(root);
    block(next, codex.id);
    expect(next.active.size).toBe(0);
    expect(next.council.grants.grants).toMatchObject([{ id, councils: [council] }]);
    const status = await call(next, origin, 'council_status', { council });
    expect(status).toMatchObject({ phase: 'paused', pausedFor: 'interrupted' });
    expect(status.seats.map((x: any) => x.draft)).toEqual(['completed', 'failed']);
    const threads = next.db.state.threads.length;
    expect(await call(next, origin, 'council_start', args)).toMatchObject({ resent: true, council });
    expect(next.council.items).toHaveLength(1);
    expect(next.db.state.threads.length).toBe(threads);
    expect(next.active.size).toBe(0);
    await call(next, origin, 'council_retry', { requestId: 'boot-2', council, version: status.version });
    expect(next.active.size).toBe(1);
    await call(next, origin, 'council_stop', { council });
});

test('ACP joins only as a consented text seat: no folder, no MCP, no attachments', async () => {
    const { s, root, origin, codex } = setup();
    // The text seat's empty folder lives in the data folder, which must be outside the project.
    const project = s.db.state.projects[0];
    project.path = path.join(root, 'private-project');
    fs.mkdirSync(project.path);
    const acp = {
        ...s.db.settings.islands[0],
        id: uuid(),
        name: 'Guest',
        provider: 'acp' as const,
        preset: 'antigravity',
        exe: path.join(root, 'fixture.exe'),
        model: 'gemini-4-neon',
        args: ['acp'],
        effort: '',
    };
    s.settings({ ...s.db.settings, islands: [...s.db.settings.islands, acp] });
    // Without explicit text consent the window cannot even grant an ACP island.
    await expect(grant(s, origin, [codex.id, acp.id])).rejects.toThrow();
    const only = await grant(s, origin, [codex.id]);
    const args = ask([codex.id, acp.id]);
    const preview = await call(s, origin, 'council_preview', args);
    expect(preview).toMatchObject({ covered: false, miss: 'island' });
    expect(preview.seats[1]).toMatchObject({ mode: 'unavailable', issues: ['needs_text_consent'] });
    await s.council.command({ op: 'revoke', grant: only });
    await grant(s, origin, [codex.id, acp.id], { textOnly: [acp.id] });
    const ok = await call(s, origin, 'council_preview', args);
    expect(ok.seats[1]).toMatchObject({ mode: 'text_only', folder: 'none', tools: 'none', mcp: false });
    const { council } = await call(s, origin, 'council_start', { requestId: 'acp-1', ...args });
    const c = s.council.items[0];
    expect(c.textOnly).toEqual([acp.id]);
    expect(c.attachments).toBeUndefined();
    const guest = s.thread(c.entries[1].thread);
    expect(guest.workerAccess).toBe('ask');
    expect(s.collab.endpoint(guest.id)).toBeUndefined();
    await vi.waitFor(() => expect(c.entries[1].status).toBe('completed'), { timeout: 7000 });
    const sent = JSON.parse(fs.readFileSync(path.join(root, 'fixture-chat-calls.jsonl'), 'utf8').trim());
    expect(sent.text).toContain('Never inspect folders');
    expect(path.dirname(sent.cwd)).toBe(fs.realpathSync.native(root));
    expect(JSON.stringify(sent)).not.toMatch(/private-project|Use the current project folder/);
    await call(s, origin, 'council_stop', { council });
});

test('grant file: a damaged file is kept aside, an orphan reservation is released on load', async () => {
    const { s, root, origin, codex } = setup();
    fs.writeFileSync(file(root), '{"version":1,"grants":[{"id":"x"}],"requests":[]}');
    const damaged = new CouncilGrants(root);
    expect(damaged.grants).toEqual([]);
    expect(fs.readdirSync(root).some(f => f.startsWith('council-mcp.json.invalid-'))).toBe(true);
    const id = await grant(s, origin, [codex.id]);
    // Simulate a crash after the receipt was saved but before the council was.
    const g = s.council.grants.grants[0];
    const ghost = uuid();
    g.councils.push(ghost);
    s.council.grants.requests.push({
        key: 'a'.repeat(64),
        digest: 'b'.repeat(64),
        op: 'start',
        thread: origin,
        council: ghost,
        grant: id,
        at: Date.now(),
    });
    s.council.grants.save();
    s.close();
    services.delete(s);
    const next = open(root);
    expect(next.council.grants.grants[0].councils).toEqual([]);
    expect(next.council.grants.requests).toEqual([]);
    expect(JSON.parse(read(root)!).requests).toEqual([]);
    // Removing the chat removes its grants.
    next.remove(origin);
    expect(next.council.grants.grants).toEqual([]);
});
