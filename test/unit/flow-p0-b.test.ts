import { afterEach, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { fingerprint } from '../../src/main/receipts';
import type { Run } from '../../src/main/providers/types';
import { tr } from '../../src/shared/i18n';
import { allDone, current, signature, type Task } from '../../src/shared/tasks';
import { flowMarker, flowNote, flowP0, passFlowReview } from '../fixtures/flow-p0';
import { tempDir } from '../fixtures/temp-dir';

// Bind the shared A fixture to a real service, with a fake provider that records the
// exact text it receives. Nothing here starts a CLI, a model or Electron.
const open: Service[] = [];
afterEach(() => {
    for (const s of open.splice(0)) s.close();
    vi.restoreAllMocks();
});
function fakeProvider(s: Service, island: string) {
    const received: string[] = [];
    s.pool.set(island, {
        async send(r: Run) {
            received.push(r.text);
        },
        async stop() {},
        close() {},
    });
    open.push(s);
    return received;
}
function bind(options: Parameters<typeof flowP0>[0] = {}) {
    const root = tempDir(path.resolve('.cache/test/flow-p0-b-')),
        cwd = path.join(root, 'project');
    fs.mkdirSync(cwd);
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    const s = new Service(db, () => {}),
        project = s.project(cwd),
        island = db.settings.islands[0].id;
    const received = fakeProvider(s, island);
    const t = s.tasks.task(
        s.tasks.command({ op: 'create', project, island, title: 'Round fixture', goal: 'read' }) as string,
    );
    const thread = s.create(project, island);
    Object.assign(s.thread(thread), { task: t.id, role: 'coordinator' });
    const f = flowP0({ ...options, island, project, task: t.id, thread });
    const { coordinator, ...board } = f.task;
    // Commands address assignments by UUID; keys, rounds and attempts stay the fixture's.
    for (const a of board.assignments) a.id = uuid();
    Object.assign(t, board);
    t.coordinator!.thread = thread;
    Object.assign(db.logs, f.logs);
    db.save();
    const reports = () => s.deliveries.rows.filter(r => r.kind === 'report');
    return { ...f, root, cwd, db, s, t, thread, island, received, reports };
}
type Bound = ReturnType<typeof bind>;
// The user's approval through the real command path, which re-enters advance().
function approve(b: Pick<Bound, 's' | 't'>, a: { id: string }, message?: string) {
    b.s.tasks.command({ op: 'action', task: b.t.id, assignment: a.id, action: 'pass', message });
}
const settle = () => new Promise(resolve => setTimeout(resolve, 30));
async function sent(b: Pick<Bound, 'received' | 'reports'>, n: number) {
    await settle();
    await vi.waitFor(() => expect(b.received).toHaveLength(n));
    expect(b.reports()).toHaveLength(n);
}
// Opt-in copy of the text the fake provider received, for the report's evidence.
function evidence(name: string, text: string) {
    if (!process.env.FLOW_P0_B_EVIDENCE) return;
    const dir = path.resolve('.cache/flow-p0-b');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name + '.txt'), text);
}
const headings = (text: string) => [...text.matchAll(/^### (\S+) /gm)].map(m => m[1]);
const markers = (text: string, prefix: string) =>
    text.match(new RegExp('REPLY\\[' + prefix + '\\d+\\]', 'g')) ?? [];

test.each([
    { size: 128, round: 8, count: 5, legacy: false },
    { size: 97, round: 6, count: 11, legacy: false },
    { size: 128, round: 8, count: 5, legacy: true },
] as const)(
    'look first, then send once: $size rows, last round $count, legacy=$legacy',
    async ({ size, round, count, legacy }) => {
        const b = bind({ size, legacy });
        const { s, t, latest, history, pending, dependency, thread, received } = b;
        // Every old row carries its own reply marker; none may come back.
        expect(history).toHaveLength(size - count);
        s.tasks.advance(t);
        s.tasks.advance(t);
        await sent(b, 0);
        expect(allDone(t)).toBe(false);

        approve(b, pending);
        await sent(b, 1);
        const text = received[0];
        expect(headings(text)).toEqual(latest.map(a => a.key));
        for (const a of latest) expect(text).toContain(a.title);
        expect(markers(text, 'H')).toEqual([]);
        expect(markers(text, 'N')).toEqual(latest.map(a => flowMarker(a.key)));
        expect(text).toContain(
            [
                tr(legacy ? 'board.estimatedRound' : 'board.round', { n: round }),
                tr('board.roundProgress', { done: count, total: count }),
                tr('board.cumulative', { done: size, total: size }),
            ].join(' · '),
        );
        // The cross-round decision keeps its key, valid version and note, ahead of any quote.
        const decision = current(dependency)!.decisions!.at(-1)!;
        const first = text.indexOf('### ');
        for (const part of [
            '- ' + dependency.key + tr('punct.colon') + tr('review.pass'),
            tr('review.version', { version: decision.version.slice(0, 12) }),
            tr('review.note', { note: flowNote }),
            tr('review.priority'),
        ])
            (expect(text.indexOf(part)).toBeGreaterThan(-1), expect(text.indexOf(part)).toBeLessThan(first));
        expect(text).toContain('- ' + latest[0].key + ' → ' + dependency.key);
        expect(text).not.toContain(tr('review.changed'));
        // Eligibility, signature and receipt stay whole-board.
        expect(t.reportedSignature?.startsWith(signature(t) + '\n')).toBe(true);
        expect(JSON.parse(t.reportedSignature!.split('\n')[0])).toHaveLength(size);
        expect(b.reports()[0].fingerprint).toBe(fingerprint(thread, text));
        evidence(`round-${size}${legacy ? '-legacy' : ''}`, text);

        // Same-state re-entry, a review refresh or a snapshot never sends again.
        s.tasks.advance(t);
        s.tasks.command({ op: 'checkReviews', task: t.id });
        s.changed();
        await s.tasks.report(t, true);
        await sent(b, 1);
    },
);

test.each(['failed', 'stopped', 'review', 'verifying'] as const)(
    'an open earlier row still gates the automatic summary; the manual one stays whole-board: %s',
    async state => {
        const b = bind();
        const { s, t, workspace, pending, received } = b;
        const r = current(workspace)!;
        if (state === 'review') workspace.gate = 'review';
        else if (state === 'verifying')
            r.verify = { id: 'check', command: 'fixture', at: 1, status: 'running' };
        else r.status = state;
        approve(b, pending);
        s.tasks.advance(t);
        await sent(b, 0);
        const manual = s.tasks.command({ op: 'report', task: t.id }) as Promise<void>;
        if (state === 'review' || state === 'verifying') {
            await expect(manual).rejects.toThrow(tr('engine.assignmentsAreUnfinishedOrTheCoordinatorThread'));
            await sent(b, 0);
            return;
        }
        await manual;
        await sent(b, 1);
        expect(headings(received[0])).toEqual(t.assignments.map(a => a.key));
        expect(markers(received[0], 'H')).toHaveLength(123);
        expect(markers(received[0], 'N')).toHaveLength(5);
        expect(received[0]).not.toContain(tr('board.cumulative', { done: 127, total: 128 }));
        evidence('manual-whole-' + state, received[0]);
    },
);

test('a changed prerequisite blocks the round; only its re-approval, version and note travel', async () => {
    const b = bind();
    const { t, latest, dependency, pending, received } = b;
    const r = current(dependency)!;
    const old = r.decisions!.at(-1)!;
    // The delivered version moved after the old pass.
    r.reviewVersion = 'moved';
    approve(b, pending);
    await sent(b, 0);
    expect(allDone(t)).toBe(false);
    // The stale pass is refreshed, never applied to the new version.
    expect(() => approve(b, dependency, 'second note')).toThrow(tr('review.changed'));
    await sent(b, 0);
    approve(b, dependency, 'second note');
    await sent(b, 1);
    const text = received[0],
        now = r.decisions!.at(-1)!;
    expect(now.at).not.toBe(old.at);
    expect(headings(text)).toEqual(latest.map(a => a.key));
    expect(markers(text, 'H')).toEqual([]);
    expect(text).toContain(tr('review.note', { note: 'second note' }));
    expect(text).toContain(new Date(now.at).toISOString());
    expect(text).toContain(tr('review.version', { version: now.version.slice(0, 12) }));
    expect(text).not.toContain(flowNote);
    expect(text).not.toContain(new Date(old.at).toISOString());
    expect(text.indexOf(tr('review.note', { note: 'second note' }))).toBeLessThan(text.indexOf('### '));
    // Re-decided during this round: one change line, still without its reply.
    expect(text).toContain(tr('review.changed') + '\n- ' + dependency.key + ' ' + dependency.title);
    evidence('dependency-reapproved', text);
});

test('an earlier deliverable rewritten after the round summary is sent once more, distinguishably', async () => {
    const b = bind();
    const { s, t, cwd, db, latest, history, pending, thread, received } = b;
    const old = history[9],
        file = path.join(cwd, 'docs', 'h010.md');
    old.deliverables = ['docs/h010.md'];
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, 'round 1');
    const ended = current(old)!.endedAt! / 1000;
    fs.utimesSync(file, ended, ended);
    db.save();
    approve(b, pending);
    await sent(b, 1);
    expect(received[0]).not.toContain('docs/h010.md');
    const run = s.active.get(thread)!;
    run.accepted?.();
    run.n.end('completed');
    await vi.waitFor(() => expect(s.active.has(thread)).toBe(false));
    s.tasks.advance(t);
    await sent(b, 1);

    // A later worker rewrites the round-1 file: statuses stay, the whole-board outcome does not.
    const before = t.reportedSignature!;
    fs.writeFileSync(file, 'round 8');
    const later = Date.now() / 1000 + 5;
    fs.utimesSync(file, later, later);
    s.tasks.advance(t);
    await sent(b, 2);
    const text = received[1];
    expect(text).not.toBe(received[0]);
    expect(headings(text)).toEqual(latest.map(a => a.key));
    expect(markers(text, 'H')).toEqual([]);
    expect(text).toContain(tr('review.changed') + '\n- ' + old.key + ' ' + old.title);
    expect(text).toContain(
        tr('prompt.file', {
            path: 'docs/h010.md',
            status: tr('engine.present') + ' · ' + fs.statSync(file).mtime.toISOString(),
        }),
    );
    expect(t.reportedSignature).not.toBe(before);
    expect(t.reportedSignature!.split('\n')[0]).toBe(before.split('\n')[0]);
    s.tasks.advance(t);
    await sent(b, 2);
    evidence('earlier-delivery-changed', text);
});

test('an unmerged earlier workspace is one open line and a visible wait, not a sixth result', async () => {
    const b = bind({ unmerged: true });
    const { latest, workspace, pending, received } = b;
    latest[1].dependsOn = [workspace.key];
    approve(b, pending);
    await sent(b, 1);
    const text = received[0];
    expect(headings(text)).toEqual(latest.map(a => a.key));
    expect(markers(text, 'H')).toEqual([]);
    expect(text).toContain(
        tr('inbox.potentialIssues') +
            tr('punct.colon') +
            '\n- ' +
            workspace.key +
            ' ' +
            workspace.title +
            tr('punct.colon') +
            tr('worktree.awaitingMerge'),
    );
    expect(text).toContain(
        '- ' +
            latest[1].key +
            ' → ' +
            workspace.key +
            tr('engine.separator') +
            tr('worktree.awaitingMerge') +
            tr('engine.separator210'),
    );
    expect(text.split(workspace.key + ' ' + workspace.title)).toHaveLength(2);
    evidence('unmerged-workspace', text);
});

const pauses: [string, (b: Bound) => () => void][] = [
    ['halted', b => ((b.t.halted = { at: 1, stopped: [] }), () => delete b.t.halted)],
    ['budget', b => vi.spyOn(b.s.limits, 'exhausted').mockReturnValue(true).mockRestore],
    ['quota', b => vi.spyOn(b.s.limits, 'executionHeld').mockReturnValue(true).mockRestore],
    ['login', b => vi.spyOn(b.s.tasks.recovery, 'held').mockReturnValue(true).mockRestore],
    [
        'stage',
        b => ((b.t.stageEnds = { 8: { at: 1, signature: signature(b.t) } }), () => delete b.t.stageEnds),
    ],
];
test.each(pauses)(
    '%s: no automatic summary while paused or finished, one after it clears',
    async (_, pause) => {
        const b = bind();
        passFlowReview(b.pending);
        const resume = pause(b);
        b.s.tasks.advance(b.t);
        b.s.tasks.advance(b.t);
        await sent(b, 0);
        resume();
        b.s.tasks.advance(b.t);
        await sent(b, 1);
        expect(headings(b.received[0])).toEqual(b.latest.map(a => a.key));
    },
);

test('restart and an uncertain delivery never resend the round summary, even without its signature', async () => {
    const b = bind();
    approve(b, b.pending);
    await sent(b, 1);
    expect(b.reports()[0].state).toBe('sending');
    const boot = new Service(new Store(b.root), () => {});
    boot.db.settings.checkpoints.enabled = false;
    const again = fakeProvider(boot, b.island);
    // Worker journals are durable in a real run; the fixture keeps them in memory.
    Object.assign(boot.db.logs, b.logs);
    const q = boot.tasks.task(b.t.id);
    const reports = () => boot.deliveries.rows.filter(r => r.kind === 'report');
    boot.tasks.advance(q);
    await settle();
    expect(reports().map(r => r.state)).toEqual(['uncertain']);
    delete q.reportedSignature;
    boot.tasks.advance(q);
    await settle();
    expect(again).toEqual([]);
    expect(reports()).toHaveLength(1);
    // Re-read after advance(); the delete above narrowed the property for the compiler.
    const reserved: string | undefined = boot.tasks.task(q.id).reportedSignature;
    expect(reserved?.startsWith(signature(q) + '\n')).toBe(true);
});

test('a whole-board summary already delivered for this outcome is not re-sent as a round slice', async () => {
    const b = bind();
    const { s, t, thread, pending, received } = b;
    t.reportToCoordinator = false;
    approve(b, pending);
    await sent(b, 0);
    await (s.tasks.command({ op: 'report', task: t.id }) as Promise<void>);
    await sent(b, 1);
    expect(headings(received[0])).toHaveLength(128);
    const run = s.active.get(thread)!;
    run.accepted?.();
    run.n.end('completed');
    await vi.waitFor(() => expect(s.active.has(thread)).toBe(false));
    // A halt during that summary, or an older save, cleared the signature.
    delete t.reportedSignature;
    t.reportToCoordinator = true;
    s.tasks.advance(t);
    await sent(b, 1);
    expect(t.reportedSignature).toBeDefined();
});

test('a board with a single round keeps the previous whole-board text', async () => {
    const b = bind();
    const { t, latest, pending, received } = b;
    t.assignments = latest;
    latest[0].dependsOn = [];
    approve(b, pending);
    await sent(b, 1);
    expect(headings(received[0])).toEqual(latest.map(a => a.key));
    expect(received[0]).not.toContain(tr('board.cumulative', { done: 5, total: 5 }));
    expect(received[0]).not.toContain(tr('task.dependencies') + tr('punct.colon'));
});
