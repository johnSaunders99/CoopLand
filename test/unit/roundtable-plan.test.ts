import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { CouncilStore } from '../../src/main/council-store';
import { CouncilAcp } from '../../src/main/council-acp';
import { CouncilCard } from '../../src/renderer/council';
import { WorkDialog } from '../../src/renderer/collaboration';
import {
    councilCitations,
    councilLines,
    selectedLines,
    type Council,
    type CouncilSetup,
    type CouncilHandoff,
} from '../../src/shared/council';
import { current, currentDecision, done, latestCheck, type CollaborationDraft } from '../../src/shared/tasks';
import { tr } from '../../src/shared/i18n';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const services: Service[] = [];
afterEach(() => {
    for (const s of services.splice(0)) if (!s.closing) s.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

function fixture() {
    const root = tempDir(path.resolve('.cache/test/q21-'));
    vi.stubEnv('COOPLAND_FAKE', '1');
    vi.stubEnv('COOPLAND_DATA', root);
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    const host = db.settings.islands[0],
        other = { ...host, name: 'Second', id: uuid() };
    const guest = {
        ...host,
        id: uuid(),
        name: 'Guest',
        provider: 'acp' as const,
        preset: 'antigravity',
        model: 'gemini-4-neon',
        effort: '',
    };
    db.settings.islands = [host, other, guest];
    db.configure(db.settings);
    const s = new Service(db, () => {});
    services.push(s);
    for (const i of [host, other])
        s.pool.set(i.id, {
            async send() {},
            async stop(r) {
                r.n.end('interrupted');
            },
            close() {},
        });
    const origin = s.create(s.project(root), host.id, { permission: 'ask', model: '', effort: '' });
    const seat = { island: host.id, model: '', effort: '' };
    const setup: CouncilSetup = {
        origin,
        mode: 'compare',
        question: 'Plan?',
        rounds: 1,
        seats: [seat, { ...seat, island: other.id }],
    };
    const work: CollaborationDraft = {
        op: 'collaborate',
        thread: origin,
        through: 0,
        title: 'Implementation',
        goal: 'Original task',
        implementer: other.id,
        permission: 'ask',
        checkMode: 'none',
        criteria: '',
        gate: 'review',
        maxRevisions: 1,
    };
    const finish = async (id: string, text: string) => {
        const r = s.active.get(id)!;
        r.n.emit('message.done', { role: 'assistant', id: 'result', text });
        r.n.end('completed');
        await new Promise<void>(resolve => setImmediate(resolve));
    };
    const start = async (changes: Partial<CouncilSetup> = {}) => {
        await s.council.command({ op: 'start', setup: { ...setup, ...changes } });
        return s.council.items.at(-1)!;
    };
    const discuss = async () => {
        const c = await start();
        await finish(
            c.entries[0].thread,
            block('proposal', {
                summary: 'Skip summary',
                steps: ['Edit this'],
                risks: ['Skip risk'],
                effort: 'low',
            }),
        );
        await finish(c.entries[1].thread, 'Second point\nOmit this');
        expect(c.phase).toBe('deciding');
        const [a, b] = c.entries;
        const selected = { [b.thread + ':0']: 'Second point', [a.thread + ':1']: 'Edited first' };
        const command = { op: 'excerpt' as const, id: c.id, origin, round: c.round, selected };
        const goal = (await s.council.command(command)) as string;
        const groups = councilLines(s.index(), c);
        const ref: CouncilHandoff = { id: c.id, round: c.round, citations: councilCitations(groups, goal) };
        return { c, groups, command, goal, ref };
    };
    return { s, host, other, guest, origin, root, work, setup, start, discuss, finish };
}
const block = (tag: string, data: unknown) => '```coopland-' + tag + '\n' + JSON.stringify(data) + '\n```';
const verdict = (version: string, pass: boolean) =>
    JSON.stringify({
        version,
        items: [
            { index: 1, pass: true, reason: 'fine' },
            { index: 2, pass, reason: pass ? 'fine' : 'repair the export' },
        ],
    });

test('excerpt preview is read-only, deterministic, and includes only edited selections in seat order', async () => {
    const { s, origin, discuss } = fixture();
    const { c, groups, command, goal, ref } = await discuss();
    expect(goal).toBe(selectedLines(groups, command.selected));
    expect(goal).toContain(tr('council.round', { n: 1 }));
    expect(goal).toContain('#2]\nEdited first');
    expect(goal).toContain('#1]\nSecond point');
    expect(goal.indexOf('Edited first')).toBeLessThan(goal.indexOf('Second point'));
    expect(goal).not.toMatch(/Skip|Omit|Edit this|coopland-proposal/);
    expect(ref.citations).toEqual([c.entries[0].thread + ':1', c.entries[1].thread + ':0']);
    const revision = s.council.revision;
    expect(await s.council.command(command)).toBe(goal);
    expect(s.council.revision).toBe(revision);
    expect(c.decision).toBeUndefined();
    expect(s.active.size).toBe(0);
    expect(s.db.logs[origin] ?? []).toEqual([]);
    expect(s.db.state.tasks).toEqual([]);
});

test('invalid or stale selections fail as a unit; a stopped discussion cannot be promoted', async () => {
    const { s, discuss, work, origin } = fixture();
    const { command, c, goal, ref } = await discuss();
    const id = Object.keys(command.selected)[0];
    for (const selected of [
        {},
        { ...command.selected, unknown: 'x' },
        { [id]: '  ' },
        { [id]: 'a\0b' },
        { [id]: 'x'.repeat(200000) },
        { [id]: 42 },
    ]) {
        await expect(
            s.council.command({ ...command, selected: selected as Record<string, string> }),
        ).rejects.toThrow();
    }
    await expect(s.council.command({ ...command, origin: uuid() })).rejects.toThrow();
    await s.council.command({ op: 'stop', id: c.id });
    await expect(s.council.command(command)).rejects.toThrow();
    expect(() => s.taskCommand({ ...work, goal, council: ref })).toThrow();
    expect(() =>
        s.taskCommand({ op: 'fromThread', title: 'Draft', thread: origin, council: ref, goal }),
    ).toThrow();
    expect(s.db.state.tasks).toEqual([]);
    expect(s.thread(origin).task).toBeUndefined();
});

test('only current drafts and synthesis are selectable after revision; never blind reviews or old threads', async () => {
    const { s, start, finish, origin, work } = fixture();
    const c = await start({
        mode: 'council',
        rounds: 2,
        synthesis: { island: work.implementer, model: '', effort: '' },
    });
    const runRound = async () => {
        for (const step of ['draft', 'review', 'synthesis']) {
            for (const e of c.entries.filter(e => e.round === c.round && e.step === step)) {
                await finish(
                    e.thread,
                    step === 'synthesis'
                        ? block('synthesis', {
                              summary: 'Merged',
                              steps: ['Result'],
                              disagreements: ['Conflict'],
                          })
                        : step + ' ' + c.round,
                );
            }
        }
        expect(c.phase).toBe('deciding');
    };
    await runRound();
    const old = {
        op: 'excerpt' as const,
        id: c.id,
        origin,
        round: 1,
        selected: { [c.entries[0].thread + ':0']: 'first' },
    };
    const goal = (await s.council.command(old)) as string;
    await s.council.command({ op: 'revise', id: c.id, feedback: 'Try again' });
    await runRound();
    await expect(s.council.command(old)).rejects.toThrow();
    await expect(s.council.command({ ...old, round: 2 })).rejects.toThrow();
    expect(() => s.taskCommand({ ...work, goal, council: { id: c.id, round: 1 } })).toThrow();
    const review = c.entries.find(e => e.round === 2 && e.step === 'review')!;
    await expect(
        s.council.command({ ...old, round: 2, selected: { [review.thread + ':0']: 'x' } }),
    ).rejects.toThrow();
    const merged = c.entries.at(-1)!;
    const result = await s.council.command({
        ...old,
        round: 2,
        selected: { [merged.thread + ':1']: 'Result' },
    });
    expect(result).toContain(tr('council.synthesis'));
    expect(result).toContain(tr('council.round', { n: 2 }));
    expect(result).not.toMatch(/Conflict|Merged/);
    expect(s.db.state.tasks).toEqual([]);
});

test('the latest failed retry cannot fall back to an older successful proposal', async () => {
    const { s, discuss, work } = fixture();
    const { c, command, goal, ref } = await discuss();
    c.entries.push({ ...c.entries[0], thread: uuid(), status: 'failed' });
    await expect(s.council.command(command)).rejects.toThrow();
    await expect(s.council.command({ op: 'adopt', id: c.id, round: 1, seat: 0 })).rejects.toThrow();
    expect(() => s.taskCommand({ ...work, goal, council: ref })).toThrow();
    expect(c.decision).toBeUndefined();
});

test.each(['fromThread', 'collaborate'] as const)(
    '%s checks citations and whole proposal identity before claiming the source',
    async op => {
        const { s, work, origin, discuss, root } = fixture();
        const { c, goal, ref } = await discuss();
        const command = op === 'fromThread' ? { op, thread: origin, through: 0, title: 'New' } : work;
        for (const invalid of [
            { ...ref, round: 2 },
            { ...ref, id: uuid() },
            { ...ref, citations: ['unknown'] },
            { ...ref, citations: [] },
            { id: c.id, round: 1, seat: 0 },
        ]) {
            expect(() => s.taskCommand({ ...command, goal, council: invalid })).toThrow();
        }
        expect(() => s.taskCommand({ ...command, goal: 'No source', council: ref })).toThrow();
        expect(() => s.taskCommand({ ...command, goal: goal + '\n' + goal, council: ref })).toThrow();
        expect(s.thread(origin).task).toBeUndefined();
        const saved = { ...command, goal: goal + '\nExtra instruction', council: ref };
        const task = s.taskCommand(saved) as string;
        expect(() => s.taskCommand(saved)).toThrow();
        const t = s.tasks.task(task);
        expect(t.goal).toBe(saved.goal);
        expect(t.councilSources).toEqual([c.id]);
        expect(t.draft?.assignments).toHaveLength(op === 'fromThread' ? 0 : 1);
        expect(t.assignments).toHaveLength(0);
        expect(s.active.size).toBe(0);
        expect(c.phase).toBe('deciding');
        expect(c.decision).toBeUndefined();
        s.close();
        expect(new Store(root).state.tasks[0]).toMatchObject({
            id: task,
            goal: saved.goal,
            councilSources: [c.id],
        });
    },
);

test('mixed ACP requires opt-in and text only, not an independent reviewer or a grant of write access', async () => {
    const { s, guest, setup, start, finish, work } = fixture();
    const isolated = vi.spyOn(CouncilAcp.prototype, 'send').mockImplementation(async () => {});
    const seats = [setup.seats[0], { island: guest.id, model: guest.model, effort: '' }];
    await expect(start({ seats })).rejects.toThrow();
    const mixed = { ...setup, seats, textOnly: [guest.id] };
    await expect(
        s.council.command({
            op: 'start',
            setup: mixed,
            attachments: { images: [], files: [{ name: 'x.txt', text: 'private' }], confirm: '' },
        }),
    ).rejects.toThrow(tr('council.acpFiles'));
    expect(s.council.items).toHaveLength(0);
    const c = await start(mixed);
    const [native, acp] = c.entries;
    expect(s.thread(native.thread).workerAccess).toBe('read');
    expect(s.thread(acp.thread).workerAccess).toBe('ask');
    expect(isolated).toHaveBeenCalledOnce();
    const [run] = isolated.mock.calls[0];
    expect(run.getMcp).toBeUndefined();
    expect(run.images).toBeUndefined();
    expect(run.text).toContain('Discuss only the supplied text');
    await finish(native.thread, 'Option');
    await finish(acp.thread, 'Advice');
    const ref = { id: c.id, round: 1, seat: 1 };
    expect(() =>
        s.taskCommand({
            ...work,
            goal: 'Advice',
            council: ref,
            checkMode: 'reviewer',
            criteria: 'Check',
            reviewer: guest.id,
        }),
    ).toThrow();
    expect(s.db.state.tasks).toEqual([]);
    expect(s.active.size).toBe(0);
    const task = s.taskCommand({ ...work, goal: 'Advice', council: ref }) as string;
    expect(s.tasks.task(task).draft?.assignments[0]).toMatchObject({
        permission: 'ask',
        island: work.implementer,
    });
    expect(s.active.size).toBe(0);
});

test('discuss, stage, approve, revise only failed criteria, then require a separate human decision', async () => {
    const { s, discuss, work, host, finish } = fixture();
    const { c, goal, ref } = await discuss();
    const draft = {
        ...work,
        goal,
        council: ref,
        checkMode: 'reviewer' as const,
        reviewer: host.id,
        criteria: 'preserve colors\nexport',
    };
    const task = s.taskCommand(draft) as string;
    const t = s.tasks.task(task);
    t.reportToCoordinator = false;
    expect(s.active.size).toBe(0);
    expect(() => s.taskCommand({ ...draft, task, revision: t.planRevision })).toThrow(tr('co.used'));
    s.taskCommand({ op: 'approve', task });
    const [a, b] = t.assignments;
    const id = current(a)!.thread;
    expect(c.entries.some(e => e.thread === id)).toBe(false);
    expect(s.active.get(id)!.text.split('Edited first')).toHaveLength(2);
    await finish(id, 'first result');
    const review = () => current(b)!.thread;
    expect(s.thread(review()).options.permission).toBe('read');
    const old = current(a)!.reviewVersion!;
    await finish(review(), verdict(old, false));
    expect(current(a)?.kind).toBe('revise');
    expect(s.active.get(id)!.text).toContain('repair the export');
    expect(s.active.get(id)!.text).not.toContain('preserve colors');
    await finish(id, 'fixed');
    expect(current(a)!.reviewVersion).not.toBe(old);
    await finish(review(), verdict(current(a)!.reviewVersion!, true));
    expect(latestCheck(a)?.state).toBe('pass');
    expect(done(a)).toBe(false);
    s.taskCommand({ op: 'action', action: 'pass', task, assignment: a.id, message: 'Approved export' });
    expect(currentDecision(a)?.note).toBe('Approved export');
    const linked = renderToStaticMarkup(
        createElement(CouncilCard, { s: s.snapshot(), c, fill: vi.fn(), open: vi.fn() }),
    );
    expect(linked).toContain(tr('co.independent'));
    expect(linked).toContain(tr('review.note', { note: 'Approved export' }));
    expect(done(a)).toBe(true);
    expect(c.decision).toBeUndefined();
});

test.each(['reviewer', 'coordinator'] as const)(
    'carry approved notes by dependency into a later round and its %s check only after confirmation',
    async mode => {
        const { s, discuss, work, host, finish, origin } = fixture();
        // Simple delegation does not require a discussion.
        const task = s.taskCommand(work) as string;
        const t = s.tasks.task(task);
        t.reportToCoordinator = false;
        expect(s.council.items).toEqual([]);
        s.taskCommand({ op: 'approve', task });
        const first = t.assignments[0];
        await finish(current(first)!.thread, 'Prior suggestion');
        const note = 'Keep the original palette';
        s.taskCommand({ op: 'action', task, assignment: first.id, action: 'pass', message: note });
        const { at, version } = currentDecision(first)!;
        const { goal, c, ref } = await discuss();
        expect(s.db.logs[c.entries[0].thread].some(e => String(e.data.text).includes(note))).toBe(false);
        const link = { key: first.key, at, version };
        const next = {
            ...work,
            task,
            goal,
            checkMode: mode,
            reviewer: mode === 'reviewer' ? host.id : undefined,
            criteria: 'palette\nexport',
            revision: t.planRevision,
            council: { ...ref, notes: [link] },
        };
        for (const notes of [
            [{ ...link, at: at + 1 }],
            [{ ...link, version: 'old' }],
            [link, link],
            [{ ...link, key: 'missing' }],
        ]) {
            const council: CouncilHandoff = { ...ref, notes };
            expect(() => s.taskCommand({ ...next, council })).toThrow();
        }
        expect(t.roundDraft).toBeUndefined();
        s.taskCommand(next);
        expect(t.roundDraft?.[1]).toMatchObject({ key: 'A2', dependsOn: ['A'], brief: goal });
        expect(t.assignments).toHaveLength(1);
        expect(t.goal).toBe(work.goal);
        expect(s.active.size).toBe(0);
        s.taskCommand({ op: 'cancelRound', task, revision: t.planRevision! });
        expect(t.councilSources).toEqual([]);
        expect(t.roundDraft).toBeUndefined();
        expect(() => s.taskCommand(next)).toThrow();
        expect(currentDecision(first)?.note).toBe(note);
        s.taskCommand({ ...next, revision: t.planRevision });
        s.taskCommand({ op: 'confirmPlan', phase: 'active', task, revision: t.planRevision!, full: [] });
        const a = t.assignments[1];
        expect(a.round).toBe(2);
        const run = s.active.get(current(a)!.thread)!;
        expect(run.text.split(note)).toHaveLength(2);
        expect(run.text.indexOf(note)).toBeLessThan(run.text.indexOf('Prior suggestion'));
        expect(a.brief).not.toContain(note);
        await finish(run.thread.id, 'New work');
        const reviewer = mode === 'reviewer' ? current(t.assignments[2])!.thread : origin;
        const review = s.active.get(reviewer)!;
        expect(review.text.split(note)).toHaveLength(2);
        expect(review.text).not.toContain('Prior suggestion');
        expect(review.options.permission).toBe(mode === 'reviewer' ? 'read' : 'ask');
        expect(currentDecision(first)?.note).toBe(note);
        expect(t.councilSources).toEqual([c.id]);
    },
);

test('a failed save leaves the round, source and task revision available for retry', async () => {
    const { s, discuss, work } = fixture();
    const task = s.taskCommand(work) as string;
    const { goal, c, ref } = await discuss();
    const t = s.tasks.task(task);
    const next = { ...work, task, goal, council: ref, revision: t.planRevision };
    vi.spyOn(s.db, 'save').mockImplementationOnce(() => {
        throw Error('disk');
    });
    expect(() => s.taskCommand(next)).toThrow('disk');
    expect(t.councilSources).toBeUndefined();
    expect(t.draft?.assignments).toHaveLength(1);
    s.taskCommand(next);
    expect(t.councilSources).toEqual([c.id]);
    s.taskCommand({ op: 'discardWork', task, revision: t.planRevision!, key: 'A2' });
    expect(t.draft?.assignments).toHaveLength(1);
    expect(t.councilSources).toEqual([]);
    expect(s.active.size).toBe(0);
});

test('card and handoff show the source, roles and draft boundary without taking action', async () => {
    const { s, origin, discuss, work } = fixture();
    const { goal, c, ref } = await discuss();
    const fill = vi.fn(),
        promote = vi.fn();
    const card = (item: Council) =>
        renderToStaticMarkup(
            createElement(CouncilCard, { s: s.snapshot(), c: item, fill, promote, open: vi.fn() }),
        );
    expect(card(c)).toContain('picks-task');
    const html = renderToStaticMarkup(
        createElement(WorkDialog, {
            s: s.snapshot(),
            thread: s.thread(origin),
            seed: { ...work, goal, council: ref },
            access: 'ask',
            close: vi.fn(),
            created: vi.fn(),
        }),
    );
    for (const key of [
        'co.host',
        'co.impl',
        'co.reviewer',
        'co.release',
        'co.share',
        'co.safe',
        'co.keepSources',
    ])
        expect(html).toContain(tr(key));
    expect(html).toContain('Edited first');
    expect(html).not.toContain('Skip risk');
    s.taskCommand({ ...work, council: ref, goal });
    expect(card(c)).not.toMatch(/picks-task|council-promote/);
    expect(card(c)).toContain(tr('co.used'));
    expect(card(c)).toContain('co-linked');
    for (const key of ['co.impl', 'co.release', 'co.share']) expect(card(c)).toContain(tr(key));
    expect(fill).not.toHaveBeenCalled();
    expect(promote).not.toHaveBeenCalled();
});

test('failed adoption after a draft commit leaves the draft intact and allows a single retry of the vote', async () => {
    const { s, work, discuss } = fixture();
    const { c } = await discuss();
    await s.council.command({ op: 'defer', id: c.id });
    const task = s.taskCommand({
        ...work,
        council: { id: c.id, round: 1, seat: 1 },
        goal: c.entries[1].text,
    }) as string;
    const vote = { op: 'adopt' as const, id: c.id, seat: 1, round: 1 };
    vi.spyOn(CouncilStore.prototype, 'save').mockImplementationOnce(() => {
        throw Error('disk');
    });
    await expect(s.council.command(vote)).rejects.toThrow('disk');
    expect(c.phase).toBe('set-aside');
    expect(c.decision).toBeUndefined();
    expect(s.tasks.task(task).councilSources).toEqual([c.id]);
    await s.council.command(vote);
    await expect(s.council.command(vote)).rejects.toThrow();
    expect(c.decision).toMatchObject({ seat: 1 });
    expect(s.db.state.tasks).toHaveLength(1);
    expect(s.active.size).toBe(0);
});

test('undoing an excerpt draft before approval restores the original chat and releases its source', async () => {
    const { s, work, discuss, origin } = fixture();
    const { c, ref, goal } = await discuss();
    const next = { ...work, goal, council: ref };
    const task = s.taskCommand(next) as string;
    const t = s.tasks.task(task);
    s.taskCommand({
        op: 'undoPromotion',
        thread: origin,
        task,
        revision: t.planRevision!,
        descriptionRevision: 0,
        through: 0,
    });
    expect(s.db.state.tasks).toHaveLength(0);
    expect(s.thread(origin).task).toBeUndefined();
    expect(s.thread(origin).role).toBeUndefined();
    expect(c.phase).toBe('deciding');
    const again = s.taskCommand(next) as string;
    expect(s.tasks.task(again).councilSources).toEqual([c.id]);
    expect(s.active.size).toBe(0);
});

test('without an explicit link, a past approval note is not sent to a new implementer or reviewer', async () => {
    const { s, work, discuss, finish, host } = fixture();
    const task = s.taskCommand(work) as string;
    const t = s.tasks.task(task);
    t.reportToCoordinator = false;
    s.taskCommand({ op: 'approve', task });
    const first = t.assignments[0];
    await finish(current(first)!.thread, 'Not related');
    const note = 'Do not share with later rounds';
    s.taskCommand({ op: 'action', task, assignment: first.id, action: 'pass', message: note });
    const { goal, ref } = await discuss();
    s.taskCommand({
        ...work,
        task,
        goal,
        council: ref,
        revision: t.planRevision,
        checkMode: 'reviewer',
        reviewer: host.id,
        criteria: 'export',
    });
    s.taskCommand({ op: 'confirmPlan', task, phase: 'active', revision: t.planRevision!, full: [] });
    const [, impl, review] = t.assignments;
    expect(impl.dependsOn).toEqual([]);
    const run = s.active.get(current(impl)!.thread)!;
    expect(run.text).not.toContain(note);
    await finish(run.thread.id, 'Exported');
    expect(s.active.get(current(review)!.thread)!.text).not.toContain(note);
    expect(currentDecision(first)?.note).toBe(note);
});
