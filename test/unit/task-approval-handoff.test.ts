import { writeFixture } from '../fixtures/write-fixture';
import { taskCatalog } from '../fixtures/effort-catalog';
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { Claude } from '../../src/main/providers/claude';
import { Codex } from '../../src/main/providers/codex';
import type { Run } from '../../src/main/providers/types';
import { TaskPage } from '../../src/renderer/task-page';
import { languages, setLanguage, tr } from '../../src/shared/i18n';
import {
    current,
    currentDecision,
    fresh,
    roundDelta,
    status,
    type Action,
    type Assignment,
    type Input,
} from '../../src/shared/tasks';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const services = new Set<Service>();
afterEach(() => {
    for (const s of services) if (!s.closing) s.close();
    services.clear();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    setLanguage('zh-TW');
});
const advice = '完整圖集暫不放行';
const note = '通過，但請修正坐姿';
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
function expectPass(text: string) {
    expect(text).toContain('ART1-R');
    expect(text).toContain(tr('review.pass'));
    expect(text).toContain(tr('review.priority'));
    expect(text).toContain(tr('review.advice'));
    expect(text).toContain(advice);
    expect(text.split(note)).toHaveLength(2);
    expect(text.indexOf(note)).toBeLessThan(text.indexOf(advice));
}

// Use the real engine, store, event stream, scheduler and receipts; replace only CLI I/O.
function setup(gate: Input['gate'] = 'review', files = true) {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const dir = tempDir(path.resolve('.cache/test/approval-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    const runs: Run[] = [];
    const send = async (r: Run) => {
        r.beforePrompt!();
        r.thread.remote ??= uuid();
        r.accepted?.();
        runs.push(r);
    };
    vi.spyOn(Claude.prototype, 'send').mockImplementation(send);
    vi.spyOn(Codex.prototype, 'send').mockImplementation(send);
    const open = () => {
        const db = new Store(dir);
        db.settings.checkpoints.enabled = false;
        const s = new Service(db, () => {});
        taskCatalog(s);
        services.add(s);
        return s;
    };
    const s = open();
    const [other, island] = s.db.settings.islands;
    const task = s.taskCommand({
        op: 'create',
        project: s.project(dir),
        island: island.id,
        title: 'Art',
        goal: 'Atlas',
    }) as string;
    const t = s.tasks.task(task);
    t.reportToCoordinator = false;
    const assignments: Input[] = [
        {
            ...fresh(island.id, 'ART1-R'),
            title: 'Review',
            brief: 'Check poses',
            gate,
            deliverables: files ? ['review.md'] : [],
        },
        {
            ...fresh(island.id, 'ART1-F'),
            title: 'Draw',
            brief: 'Finish atlas',
            dependsOn: ['ART1-R'],
            deliverables: ['atlas.txt'],
        },
    ];
    s.taskCommand({ op: 'draft', task, assignments });
    s.taskCommand({ op: 'approve', task });
    const [review, final] = t.assignments;
    const write = (name: string, text: string) => {
        const p = path.join(dir, name);
        writeFixture(p, text);
        const time = new Date(Date.now() + 1000);
        fs.utimesSync(p, time, time);
    };
    const deliver = () => {
        if (files) write('review.md', advice);
        const run = runs.at(-1)!;
        run.n.emit('message.done', { role: 'assistant', id: 'opinion', text: advice });
        run.n.end('completed');
    };
    const act = (a: Assignment, action: Action, message?: string) =>
        s.taskCommand({ op: 'action', task, assignment: a.id, action, message });
    return { s, t, task, review, final, act, runs, write, deliver, other, open };
}

test('RC-11: ART1-F receives the pass and corrections once, before the original advice; it still owes the atlas', async () => {
    const { s, t, task, review, final, act, runs, write, deliver } = setup();
    deliver();
    await flush();
    expect(status(t, review)).toBe('review');
    expect(status(t, final)).toBe('blocked');
    act(review, 'pass', '  ' + note + '  ');
    const r = current(review)!;
    expect(currentDecision(review)).toMatchObject({
        by: 'user',
        action: 'pass',
        at: expect.any(Number),
        note,
        attempt: r.id,
        turn: r.turns[0],
        version: r.reviewVersion,
        files: [{ path: 'review.md', size: Buffer.byteLength(advice), mtimeMs: expect.any(Number) }],
    });
    expect(() => act(review, 'pass')).toThrow();
    s.tasks.advance(t);
    expect(runs).toHaveLength(2);
    expectPass(runs[1].text);
    expect(runs[1].text).toContain(r.reviewVersion!.slice(0, 12));
    expect(fs.readFileSync(path.join(runs[0].cwd, 'review.md'), 'utf8')).toBe(advice);
    runs[1].n.end('completed');
    await flush();
    expect(status(t, final)).toBe('missing');
    expect(() => act(final, 'pass')).toThrow();
    vi.stubGlobal('window', {});
    const html = renderToStaticMarkup(
        createElement(TaskPage, {
            t,
            s: s.snapshot(),
            initialDetail: review.id,
            now: Date.now(),
            act: async () => {},
            open: () => {},
            leave: () => {},
            answer: () => {},
        }),
    );
    expect(html).toContain(tr('review.pass'));
    expect(html).toContain(note);
    expect(html).toContain(tr('review.advice'));
    vi.unstubAllGlobals();
    act(final, 'continue', 'Continue');
    expectPass(runs[2].text);
    runs[2].n.end('failed');
    act(final, 'redispatch');
    expectPass(runs[3].text);
    write('atlas.txt', 'done');
    runs[3].n.end('completed');
    await flush();
    expect(status(t, final)).toBe('done');
    await s.taskCommand({ op: 'report', task });
    expectPass(runs[4].text);
    runs[4].n.end('completed');
    await s.taskCommand({ op: 'report', task });
    expect(runs).toHaveLength(5);
});

test('reopen before dispatch, resume and edited relay all rebuild the same approval from disk', async () => {
    const { s, t, task, review, act, runs, deliver, open, other } = setup();
    t.autoDispatch = false;
    deliver();
    act(review, 'pass', note);
    await flush();
    s.close();
    const next = open(),
        state = next.tasks.task(task),
        [a, b] = state.assignments;
    expect(currentDecision(a)).toEqual(currentDecision(review));
    next.taskCommand({ op: 'action', task, assignment: b.id, action: 'dispatch' });
    expectPass(runs[1].text);
    runs[1].n.end('limit');
    next.tasks.launch(state, b, 'resume', 'Resume');
    expectPass(runs[2].text);
    runs[2].n.end('failed');
    const source = current(b)!.thread;
    const draft = next.relayDraft(source);
    expectPass(draft.appendix);
    next.relay(source, other.id, 'Edited summary' + draft.appendix, draft.options);
    expectPass(runs[3].text);
    expect(runs[3].text).toContain('Edited summary');
    expect(runs[3].island.id).toBe(other.id);
    expect(current(b)?.kind).toBe('relay');
    expect(runs[3].text).toContain('atlas.txt');
    runs[3].n.end('failed');
});

test('reassignment via the recovery queue preserves a manual decision', async () => {
    const { s, review, final, act, runs, deliver, other } = setup();
    deliver();
    act(review, 'pass', note);
    runs[1].n.emit('message.done', { role: 'assistant', id: 'work', text: 'partial' });
    runs[1].n.end('failed', 'connection lost', 'network');
    await flush();
    const recovery = s.tasks.recovery;
    const p = recovery.preview({ island: final.island, target: other.id, assignments: [final.id] });
    expect(p.rows[0].action).toBe('relay');
    recovery.confirm({ token: p.token, confirmed: true, uncertain: [final.id] });
    expect(runs[2].island.id).toBe(other.id);
    expectPass(runs[2].text);
    runs[2].n.end('failed');
});

test('a changed deliverable invalidates both a pending click and an approved version, even within one attempt', async () => {
    const { s, t, task, review, final, act, runs, write, deliver } = setup();
    t.autoDispatch = false;
    deliver();
    const r = current(review)!;
    const expected = { attempt: r.id, turn: r.turns[0], version: r.reviewVersion };
    write('review.md', 'second');
    expect(() => act(review, 'pass', note)).toThrow(tr('review.changed'));
    expect(() =>
        s.taskCommand({ op: 'action', task, assignment: review.id, action: 'pass', expected }),
    ).toThrow();
    act(review, 'pass', note);
    write('review.md', 'third');
    expect(() => act(final, 'dispatch')).toThrow();
    expect(status(t, review)).toBe('review');
    expect(currentDecision(review)).toBeUndefined();
    expect(r.decisions?.[0].note).toBe(note);
    expect(s.tasks.prompt(t, final)).not.toContain(note);
    act(review, 'pass');
    act(final, 'dispatch');
    expect(runs[1].text).toContain(tr('review.pass'));
    expect(runs[1].text).not.toContain(note);
    expect(r.decisions).toHaveLength(2);
    runs[1].n.end('failed');
    const draft = s.relayDraft(runs[1].thread.id);
    write('review.md', 'fourth');
    expect(() => s.relay(runs[1].thread.id, draft.island, draft.text, draft.options)).toThrow();
    expect(runs).toHaveLength(2);
    await flush();
});

test('another turn and a revision each require a fresh review even with no files; history is not consent', () => {
    const { s, t, review, final, act, runs, deliver } = setup('review', false);
    t.autoDispatch = false;
    deliver();
    act(review, 'pass', note);
    const r = current(review)!,
        v = r.reviewVersion;
    s.send(r.thread, 'Submit again', runs[0].options);
    deliver();
    expect(r.reviewVersion).not.toBe(v);
    expect(status(t, review)).toBe('review');
    expect(status(t, final)).toBe('blocked');
    expect(() => act(review, 'revise', '  ')).toThrow();
    act(review, 'revise', 'Correct the arms');
    expect(r.decisions?.map(d => d.action)).toEqual(['pass', 'revise']);
    expect(r.decisions?.at(-1)?.note).toBe('Correct the arms');
    expect(runs[2].text).toContain('Correct the arms');
    deliver();
    expect(current(review)?.id).not.toBe(r.id);
    expect(review.doneBy).toBeUndefined();
    expect(status(t, review)).toBe('review');
    expect(s.tasks.result(t, review, true)).not.toContain(tr('review.pass'));
    expect(s.tasks.prompt(t, final)).not.toContain(note);
});

test('an edited round gets its own gate; a new recipient of the unchanged result sees the original pass', () => {
    const { s, t, task, review, final, act, deliver, runs } = setup('review', false);
    t.autoDispatch = false;
    deliver();
    act(review, 'pass', note);
    const { assignments } = roundDelta([{ ...review, brief: 'Review the new poses' }, final], t.assignments);
    expect(assignments).toHaveLength(2);
    assignments[1].deliverables = ['atlas-v2.txt'];
    s.taskCommand({ op: 'edit', task, assignments: [review, final, ...assignments] });
    const [old, f, newReview, newFinal] = t.assignments;
    expectPass(s.tasks.prompt(t, f));
    act(newReview, 'dispatch');
    deliver();
    expect(status(t, newReview)).toBe('review');
    expect(status(t, newFinal)).toBe('blocked');
    expect(currentDecision(old)?.note).toBe(note);
    expect(runs).toHaveLength(2);
    act(newReview, 'pass', 'New instruction');
    act(newFinal, 'dispatch');
    expect(runs[2].text).not.toContain(note);
    expect(runs[2].text).toContain('New instruction');
    runs[2].n.end('failed');
});

test('retrying an immutable summary after restart cannot replay superseded consent', async () => {
    const { s, task, review, act, runs, write, deliver, open } = setup();
    deliver();
    act(review, 'pass', note);
    write('atlas.txt', 'done');
    runs[1].n.end('completed');
    await s.taskCommand({ op: 'report', task });
    expectPass(runs[2].text);
    runs[2].n.end('failed');
    const receipt = s.deliveries.rows[0];
    s.deliveries.change(receipt, 'uncertain');
    await flush();
    s.close();
    const next = open();
    write('review.md', 'new result');
    expect(() => next.receipt(receipt.id, { action: 'resend', confirmed: true })).toThrow(
        tr('review.changed'),
    );
    expect(next.deliveries.rows).toHaveLength(1);
    expect(runs).toHaveLength(3);
});

test('a verification success cannot replace a missing deliverable', async () => {
    const { s, t, review, final, runs, deliver } = setup('auto');
    s.verifier.configure(t.project, { command: 'not run', timeoutMin: 1 });
    vi.spyOn(s.verifier, 'run').mockImplementationOnce(async (_th, _turn, _auto, keep) => {
        const v = { id: 'check', command: 'not run', at: Date.now() };
        keep!({ ...v, status: 'running' });
        fs.renameSync(path.join(runs[0].cwd, 'review.md'), path.join(runs[0].cwd, 'moved.md'));
        return { ...v, status: 'passed' };
    });
    deliver();
    await flush();
    expect(status(t, review)).toBe('missing');
    expect(status(t, final)).toBe('blocked');
    expect(runs).toHaveLength(1);
});

test('a failed save leaves the gate closed and the note unpublished', () => {
    const { s, t, act, review, final, deliver, runs } = setup();
    deliver();
    vi.spyOn(s.db, 'save').mockImplementationOnce(() => {
        throw Error('disk full');
    });
    expect(() => act(review, 'pass', note)).toThrow('disk full');
    expect(status(t, review)).toBe('review');
    expect(current(review)?.decisions).toBeUndefined();
    expect(status(t, final)).toBe('blocked');
    expect(runs).toHaveLength(1);
});

test('restart rechecks a disappearing file, without reassigning work or inventing a pass', async () => {
    const { s, t, task, review, act, runs, deliver, open } = setup();
    t.autoDispatch = false;
    deliver();
    act(review, 'pass', note);
    await flush();
    s.close();
    const move = () =>
        fs.renameSync(path.join(runs[0].cwd, 'review.md'), path.join(runs[0].cwd, 'previous.md'));
    if (process.platform === 'win32') await vi.waitFor(move, { timeout: 2000, interval: 100 });
    else move();
    const next = open(),
        state = next.tasks.task(task),
        [a, b] = state.assignments;
    expect(status(state, a)).toBe('missing');
    expect(status(state, b)).toBe('blocked');
    expect(current(a)?.decisions?.[0].note).toBe(note);
    expect(next.tasks.prompt(state, b)).not.toContain(note);
    expect(runs).toHaveLength(1);
});

test('a change during a delayed handshake stops the approval at the final provider boundary', async () => {
    const { s, t, review, act, runs, deliver, write } = setup();
    deliver();
    let pending: Run | undefined;
    vi.mocked(Claude.prototype.send).mockImplementationOnce(async r => {
        pending = r;
    });
    act(review, 'pass', note);
    await flush();
    expectPass(pending!.text);
    write('review.md', 'replacement');
    expect(() => pending!.beforePrompt!()).toThrow(tr('review.changed'));
    expect(status(t, review)).toBe('review');
    expect(runs).toHaveLength(1);
    pending!.n.end('failed');
    expect(s.active.size).toBe(0);
});

test('missing manual output, explicit override and legacy doneBy are not approval', async () => {
    const { s, t, task, review, act, runs, open } = setup();
    runs[0].n.end('completed');
    expect(status(t, review)).toBe('missing');
    expect(() => act(review, 'pass')).toThrow();
    act(review, 'override', note);
    expect(runs[1].text).toContain(tr('review.override'));
    expect(runs[1].text).not.toContain(note);
    expect(runs[1].text).not.toContain(tr('review.pass'));
    runs[1].n.end('failed');
    await flush();
    const r = current(review)!;
    delete r.decisions;
    delete r.reviewVersion;
    r.status = 'completed';
    s.db.save();
    s.close();
    const next = open(),
        state = next.tasks.task(task),
        [old, b] = state.assignments;
    expect(status(state, old)).toBe('done');
    expect(current(old)?.decisions).toBeUndefined();
    expect(next.tasks.prompt(state, b)).toContain(tr('review.legacy'));
    expect(next.tasks.prompt(state, b)).not.toContain(tr('review.pass'));
});

test('an automatic result is labelled separately in every language', async () => {
    const { s, t, review, final, deliver, runs } = setup('auto');
    deliver();
    await flush();
    runs[1].n.end('completed');
    expect(status(t, final)).toBe('missing');
    for (const lang of languages) {
        setLanguage(lang);
        const text = s.tasks.result(t, review, true);
        expect(text).toContain(tr('review.auto'));
        expect(text).not.toContain(tr('review.pass'));
        expect(text).not.toContain(tr('review.priority'));
    }
});
