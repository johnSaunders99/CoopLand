import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Store } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { fresh, planTurn, renameRound, type Input } from '../../src/shared/tasks';
import { tr } from '../../src/shared/i18n';
import type { Event } from '../../src/shared/types';

// After the first round, a plan the coordinator gives in its conversation can open the task's next round: it is
// offered once, keys that clash are renamed, and nothing joins the task until an edit naming that turn is approved.
let root: string, s: Service, project: string;
beforeEach(() => {
    root = tempDir(path.resolve('.cache/test/next-round-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    s = new Service(new Store(root), () => {});
    const cfg = structuredClone(s.db.settings);
    cfg.checkpoints.enabled = false;
    s.settings(cfg);
    project = s.project(root);
});
afterEach(() => {
    s.close();
    vi.unstubAllEnvs();
});
const claude = () => s.db.settings.islands.find(i => i.provider === 'claude')!.id;
let seq = 0;
const ev = (turnId: string, kind: Event['kind'], data: Event['data'], threadId = 'th'): Event => ({
    seq: ++seq,
    at: Date.now(),
    threadId,
    turnId,
    kind,
    data,
});
const plan = (xs: Partial<Input>[]) =>
    'Here is the plan.\n\n```json\n' + JSON.stringify({ assignments: xs }) + '\n```';
const reply = (turn: string, text: string, status = 'completed', threadId = 'th') => [
    ev(turn, 'turn.started', {}, threadId),
    ev(turn, 'message.done', { role: 'assistant', id: 'm-' + turn, text }, threadId),
    ev(turn, 'turn.ended', { status }, threadId),
];
const row = (key: string, p: Partial<Input> = {}): Input => ({
    ...fresh(claude(), key),
    title: 'Do ' + key,
    brief: 'Brief ' + key,
    writeScope: ['src/' + key.toLowerCase() + '/'],
    ...p,
});

test('planTurn finds the latest finished plan, not an unfinished turn, a subagent or a plain reply', () => {
    const events = [
        ...reply('first', plan([{ key: 'A' }])),
        ...reply('summary', 'All done. Next I would fix the output.'),
        ...reply('stopped', plan([{ key: 'X' }]), 'interrupted'),
        ev('sub', 'message.done', {
            role: 'assistant',
            id: 's',
            parent: 'tool-1',
            text: plan([{ key: 'Y' }]),
        }),
        ev('sub', 'turn.ended', { status: 'completed' }),
    ];
    expect(planTurn(events)?.turn).toBe('first');
    expect(planTurn([...events, ...reply('second', plan([{ key: 'B' }]))])?.turn).toBe('second');
    expect(planTurn(reply('only', 'No json here.'))).toBeUndefined();
});

test('renameRound renames keys the task already uses and the round’s own dependencies follow', () => {
    const xs = renameRound(
        [row('A'), row('B', { dependsOn: ['A', 'D'] }), row('C', { dependsOn: ['B'] })],
        ['A', 'A2', 'B', 'D'],
    );
    expect(xs.map(x => x.key)).toEqual(['A3', 'B2', 'C']);
    // B depended on the round's own A (now A3) and on the earlier round's D, which stays.
    expect(xs[1].dependsOn).toEqual(['A3', 'D']);
    expect(xs[2].dependsOn).toEqual(['B2']);
});

test('a plan given after the first round opens the next round once, and only joins when approved', () => {
    const t = s.tasks.task(
        s.tasks.command({ op: 'create', project, title: 'T', goal: 'Plan it', island: claude() }) as string,
    );
    s.tasks.command({
        op: 'settings',
        task: t.id,
        title: t.title,
        autoDispatch: false,
        reportToCoordinator: true,
        maxParallel: 3,
    });
    s.tasks.command({ op: 'draft', task: t.id, assignments: [row('A'), row('B')] });
    s.tasks.command({ op: 'approve', task: t.id });
    const th = t.coordinator!.thread!;
    // The planning turn that made the first round is never offered again.
    t.draftTurn = 'first';
    s.db.logs[th] = reply('first', plan([row('A'), row('B')]), 'completed', th);
    expect(() => s.tasks.nextPlan(t.id)).toThrow(tr('engine.noNewPlan'));

    s.db.logs[th].push(
        ...reply(
            'later',
            plan([
                row('A', { title: 'Fix output' }),
                row('B', { dependsOn: ['A'] }),
                row('C', { deliverables: ['E:\\elsewhere\\report.md'] }),
            ]),
            'completed',
            th,
        ),
    );
    const next = s.tasks.nextPlan(t.id);
    expect(next.turn).toBe('later');
    expect(next.assignments.map(a => a.key)).toEqual(['A2', 'B2', 'C']);
    expect(next.assignments[1].dependsOn).toEqual(['A2']);
    // The path outside the project is shown, not fixed or dropped.
    expect(next.problems.length).toBeGreaterThan(0);
    // Nothing has joined the task yet.
    expect(t.assignments.map(a => a.key)).toEqual(['A', 'B']);

    const edit = (xs: Input[]) =>
        s.tasks.command({ op: 'edit', task: t.id, assignments: [...t.assignments, ...xs], from: next.turn });
    expect(() => edit(next.assignments)).toThrow();
    expect(t.assignments.map(a => a.key)).toEqual(['A', 'B']);
    expect(t.nextFrom).toBeUndefined();

    edit(next.assignments.map(a => (a.key === 'C' ? { ...a, deliverables: ['docs/report.md'] } : a)));
    expect(t.assignments.map(a => a.key)).toEqual(['A', 'B', 'A2', 'B2', 'C']);
    expect(t.assignments.find(a => a.key === 'A2')!.title).toBe('Fix output');
    expect(t.nextFrom).toBe('later');
    expect(() => s.tasks.nextPlan(t.id)).toThrow(tr('engine.noNewPlan'));

    // A later plan is offered again; "not needed" sets it aside without touching the assignments.
    s.db.logs[th].push(...reply('third', plan([row('E')]), 'completed', th));
    expect(s.tasks.nextPlan(t.id).turn).toBe('third');
    s.tasks.command({ op: 'skipPlan', task: t.id, turn: 'third' });
    expect(() => s.tasks.nextPlan(t.id)).toThrow(tr('engine.noNewPlan'));
    expect(t.assignments).toHaveLength(5);
});

test('a task still in draft or without a coordinator has no next round', () => {
    const draft = s.tasks.task(
        s.tasks.command({ op: 'create', project, title: 'D', goal: 'g', island: claude() }) as string,
    );
    expect(() => s.tasks.nextPlan(draft.id)).toThrow(tr('engine.noNewPlan'));
    expect(() => s.tasks.command({ op: 'skipPlan', task: draft.id, turn: 'x' })).toThrow();
    const plain = s.tasks.task(s.tasks.command({ op: 'create', project, title: 'P', goal: 'g' }) as string);
    expect(() => s.tasks.nextPlan(plain.id)).toThrow(tr('engine.noNewPlan'));
});
