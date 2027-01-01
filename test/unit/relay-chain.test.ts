import { taskCatalog } from '../fixtures/effort-catalog';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { defaults, Store, uuid } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { fresh } from '../../src/shared/tasks';
import { tempDir } from '../fixtures/temp-dir';
import { chain, earlier, head, superseded } from '../../src/shared/relay-chain';
import { RelaySegment, Tear, handoffNote, turnModels } from '../../src/renderer/relay-view';
import { islandCharacter, turnCharacter } from '../../src/renderer/chat-chrome';
import { setLanguage, tr } from '../../src/shared/i18n';
import type { Event, Permission, Snapshot, State, Thread } from '../../src/shared/types';

const thread = (id: string, island: string, x: Partial<Thread> = {}): Thread => ({
    id,
    project: 'p',
    island,
    title: id,
    options: { model: '', effort: '', permission: 'ask' },
    ...x,
});
const state = (threads: Thread[], x: Partial<State> = {}): State => ({
    projects: [],
    threads,
    tasks: [],
    receipts: [],
    ...x,
});
const ids = (list: Thread[]) => list.map(t => t.id);

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let service: Service | undefined;
afterEach(() => {
    service?.close();
    service = undefined;
    vi.unstubAllEnvs();
});

function assignment(permission: Permission, fromAcp = false, secondAcp = true) {
    const root = tempDir(path.resolve('.cache/test/relay-chain-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    vi.stubEnv('COOPLAND_FAKE', '1');
    const s = (service = new Service(new Store(root), () => {}));
    const cfg = structuredClone(s.db.settings);
    cfg.checkpoints.enabled = false;
    const [codex, claude] = cfg.islands;
    const acp = { ...codex, id: uuid(), provider: 'acp' as const, name: 'A', args: ['acp'] };
    const other = { ...acp, id: uuid(), name: 'B' };
    cfg.islands = [codex, acp, ...(secondAcp ? [other] : []), claude];
    s.settings(cfg);
    taskCatalog(s);
    const source = fromAcp ? acp : codex;
    s.pool.set(source.id, { async send() {}, async stop() {}, close() {} });
    const task = s.tasks.command({ op: 'create', project: s.project(root), title: 'T', goal: 'G' }) as string;
    const state = s.tasks.task(task);
    state.autoDispatch = state.reportToCoordinator = false;
    const input = {
        ...fresh(source.id, 'R'),
        permission,
        title: 'Review',
        brief: 'Check [[fake:twice]]',
        writeScope: ['docs/'],
        deliverables: permission === 'read' ? [] : ['docs/reports/R-report.md'],
    };
    s.tasks.command({ op: 'draft', task, assignments: [input] });
    s.tasks.command({ op: 'approve', task });
    const a = state.assignments[0];
    const id = s.tasks.launch(state, a, 'dispatch');
    s.active.get(id)!.n.end('failed');
    return { s, a, id, acp, other, codex, claude };
}

test.each([false, true])('full access reaches an ACP receiver as Turbo (ACP source: %s)', async fromAcp => {
    const { s, a, id, acp, other } = assignment('full', fromAcp);
    const draft = s.relayDraft(id);
    expect(draft.island).toBe(fromAcp ? other.id : acp.id);
    expect(draft.options.permission).toBe('full');
    expect(draft.text).toContain(tr('relay.assignmentPaths'));
    const dest = s.relay(id, draft.island, draft.text, draft.options);
    expect(s.active.get(dest)!.text).toBe(draft.text);
    await vi.waitFor(() => expect(s.active.has(dest)).toBe(false), { timeout: 8000 });
    expect(a.permission).toBe('full');
    expect(s.thread(dest).options.permission).toBe('full');
    const events = s.db.logs[dest];
    expect(events.filter(e => e.kind === 'permission.auto')).toHaveLength(2);
    expect(events.some(e => e.kind === 'approval.requested')).toBe(false);
    expect(events.find(e => e.kind === 'message.done' && e.data.auto === 'relay')?.data.text).toBe(
        draft.text,
    );
});

test('Turbo does not silently become native full access; ask does not inherit a target default', () => {
    const { s, id, codex, acp } = assignment('full', true, false);
    const draft = s.relayDraft(id);
    expect(draft).toMatchObject({ island: codex.id, access: 'turbo', options: { permission: 'ask' } });
    s.pool.set(codex.id, { async send() {}, async stop() {}, close() {} });
    const dest = s.relay(id, codex.id, draft.text, draft.options);
    expect(s.thread(dest).options.permission).toBe('ask');
    s.active.get(dest)!.accepted!();
    s.active.get(dest)!.n.end('failed');
    s.island(acp.id).defaultMode = 'turbo';
    expect(s.relayDraft(dest)).toMatchObject({
        island: acp.id,
        access: 'ask',
        options: { permission: 'ask' },
    });
});

test('read-only assignment skips ACP and rejects upgraded IPC submissions before changing the assignment', () => {
    const { s, a, id, acp, claude } = assignment('read');
    const draft = s.relayDraft(id);
    expect(draft).toMatchObject({ island: claude.id, access: 'read', options: { permission: 'read' } });
    for (const target of [acp, claude])
        for (const permission of ['ask', 'full'] as const)
            expect(() => s.relay(id, target.id, draft.text, { ...draft.options, permission })).toThrow(
                tr('relay.readOnlyRequired'),
            );
    expect(() => s.relay(id, acp.id, draft.text, draft.options)).toThrow();
    expect(a.attempts).toHaveLength(1);
    expect(a.permission).toBe('read');
    expect(s.thread(id).relayTo).toBeUndefined();
    const dest = s.relay(id, claude.id, draft.text, draft.options);
    expect(s.thread(dest).options.permission).toBe('read');
});

test('a relay chain follows links both ways; a missing, one-sided or removed link ends it; a loop stops', () => {
    const a = thread('a', 'i1', { relayTo: 'b' }),
        b = thread('b', 'i2', { relayFrom: { thread: 'a', turn: '1' }, relayTo: 'c' }),
        c = thread('c', 'i1', { relayFrom: { thread: 'b', turn: '2' } });
    const s = state([a, b, c]);
    for (const t of [a, b, c]) expect(ids(chain(s, t.id))).toEqual(['a', 'b', 'c']);
    expect(head(s, 'a')?.id).toBe('c');
    expect([a, b, c].map(t => superseded(s, t))).toEqual([true, true, false]);
    expect([ids(earlier(s, 'c')), ids(earlier(s, 'b')), ids(earlier(s, 'a'))]).toEqual([
        ['a', 'b'],
        ['a'],
        [],
    ]);
    // Removing the middle unlinks both neighbours (Service.remove): two chains of one.
    const split = state([
        { ...a, relayTo: undefined },
        { ...c, relayFrom: undefined },
    ]);
    expect([ids(chain(split, 'a')), ids(chain(split, 'c'))]).toEqual([['a'], ['c']]);
    // A link to a thread that is gone, or not linked back, is not followed.
    expect(ids(chain(state([a, c]), 'a'))).toEqual(['a']);
    expect(ids(chain(state([thread('a', 'i1'), b, c]), 'c'))).toEqual(['b', 'c']);
    // Pending removal counts as gone; a loop stops at the repeat.
    expect(ids(chain(state([a, b, c], { pendingRemoval: 'b' }), 'c'))).toEqual(['c']);
    expect(superseded(state([a, b, c], { pendingRemoval: 'b' }), b)).toBe(false);
    const x = thread('x', 'i1', { relayTo: 'y', relayFrom: { thread: 'y', turn: '' } }),
        y = thread('y', 'i2', { relayTo: 'x', relayFrom: { thread: 'x', turn: '' } });
    expect(ids(chain(state([x, y]), 'x'))).toEqual(['y', 'x']);
    expect(chain(state([]), 'none')).toEqual([]);
});

test('earlier segments read-only with per-turn figures; the tear names both islands and folds the handoff note', () => {
    setLanguage('zh-TW');
    const settings = defaults('zh-TW'),
        claude = settings.islands.find(i => i.provider === 'claude')!,
        codex = settings.islands.find(i => i.provider === 'codex')!;
    const ev = (seq: number, turnId: string, kind: Event['kind'], data: any): Event =>
        ({ seq, at: seq, turnId, kind, data }) as Event;
    const a = thread('a', claude.id, { relayTo: 'b' }),
        b = thread('b', codex.id, { relayFrom: { thread: 'a', turn: 't2' }, relayTo: 'c' }),
        c = thread('c', claude.id, { relayFrom: { thread: 'b', turn: 't3' } });
    const logs: Record<string, Event[]> = {
        a: [
            ev(1, 't1', 'turn.started', {}),
            ev(2, 't1', 'message.done', { role: 'user', id: 'u1', text: '做登入頁' }),
            ev(3, 't1', 'model', { name: 'claude-haiku-5-5' }),
            ev(4, 't1', 'message.done', { role: 'assistant', id: 'm1', text: '登入頁做好了' }),
            ev(5, 't1', 'turn.ended', { status: 'completed' }),
        ],
        b: [
            ev(1, 't2', 'turn.started', {}),
            ev(2, 't2', 'message.delta', { role: 'user', id: 'u2', text: '' }),
            ev(3, 't2', 'message.done', {
                role: 'user',
                id: 'u2',
                auto: 'relay',
                text: '# 接手\n登入頁已完成，接著做註冊',
            }),
            ev(4, 't2', 'message.done', { role: 'assistant', id: 'm2', text: '註冊頁做好了' }),
            ev(5, 't2', 'turn.ended', { status: 'completed' }),
        ],
        c: [ev(1, 't3', 'message.done', { role: 'user', id: 'u3', auto: 'relay', text: '接手：做忘記密碼' })],
    };
    const s = { settings, state: state([a, b, c]), logs, models: {}, inbox: [] } as unknown as Snapshot;
    expect(handoffNote(logs.b)).toContain('登入頁已完成');
    expect(turnModels(logs.a).get('t1')).toBe('claude-haiku-5-5');
    // A turn on another model draws that model's figure, unless the island's figure was picked by hand.
    expect(turnCharacter(s, claude.id, 'claude-haiku-5-5')?.key).toBe('haiku');
    expect(turnCharacter(s, claude.id, undefined)).toBe(islandCharacter(s, claude.id));
    const picked = {
        ...s,
        settings: {
            ...settings,
            islands: settings.islands.map(i => (i.id === claude.id ? { ...i, character: 'opus' } : i)),
        },
    } as Snapshot;
    expect(turnCharacter(picked, claude.id, 'claude-haiku-5-5')?.key).toBe('opus');
    const tool = () => null;
    const first = renderToStaticMarkup(
        createElement(RelaySegment, { s, t: a, first: true, tool, menu: () => {} }),
    );
    expect(first).toContain('data-testid="relay-segment-menu"');
    expect(first).toContain(tr('relay.segmentMenu', { island: claude.name }));
    expect(first).toContain('較早的一段');
    expect(first).toContain('登入頁做好了');
    expect(first).toContain('做登入頁');
    expect(first).toContain('data-turn="seg:a"');
    // A middle segment leaves its handoff note to the tear above it.
    const middle = renderToStaticMarkup(createElement(RelaySegment, { s, t: b, first: false, tool }));
    expect(middle).toContain('註冊頁做好了');
    expect(middle).not.toContain('登入頁已完成');
    const tear = renderToStaticMarkup(createElement(Tear, { s, from: a, to: b }));
    expect(tear).toContain(claude.name + ' → ' + codex.name);
    expect(tear).toContain('coopland_read_source');
    expect(tear).toMatch(/<details><summary>接手說明<\/summary>[\s\S]*登入頁已完成/);
});
