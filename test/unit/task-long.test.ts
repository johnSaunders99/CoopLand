import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store } from '../../src/main/store';
import { AssignmentEditor, TaskPage } from '../../src/renderer/task-page';
import { languages, msg, say, setLanguage, tr } from '../../src/shared/i18n';
import {
    assignmentRounds,
    cardWarnings,
    current,
    fresh,
    startedAssignments,
    validate,
    warnings,
    type Assignment,
    type Attempt,
    type Input,
    type Task,
} from '../../src/shared/tasks';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let service: Service | undefined;
afterEach(() => {
    service?.close();
    service = undefined;
    vi.unstubAllEnvs();
    setLanguage('zh-TW');
});

const attempt = (status: Attempt['status'], startedAt = 1): Attempt => ({
    n: 1,
    id: 'try',
    thread: '',
    turns: [],
    kind: 'dispatch',
    status,
    startedAt,
});
const input = (key: string, island = 'island'): Input => ({
    ...fresh(island, key),
    title: 'Work ' + key,
    brief: 'Check ' + key,
    writeScope: ['docs/'],
});
const row = (key: string, status?: Attempt['status'], start?: number): Assignment => ({
    ...input(key),
    task: 'task',
    id: key,
    attempts: status ? [attempt(status, start)] : [],
});
function setup() {
    const root = tempDir(path.resolve('.cache/test/task-long-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    const s = (service = new Service(db, () => {}));
    const island = db.settings.islands[0].id;
    // fresh() requests high. The fake adapter must advertise a concrete default, just like dispatch.
    s.models[island] = [{ model: 'fixture', default: true, efforts: ['high'] }];
    s.pool.set(island, { async send() {}, async stop() {}, close() {} });
    const task = s.tasks.command({
        op: 'create',
        project: s.project(root),
        title: 'Long',
        goal: 'Check',
    }) as string;
    const t = s.tasks.task(task);
    t.autoDispatch = t.reportToCoordinator = false;
    const make = (key: string, options?: Partial<Input>) => ({ ...input(key, island), ...options });
    const approve = (...keys: string[]) => {
        s.tasks.command({ op: 'draft', task, assignments: keys.map(k => make(k)) });
        s.tasks.command({ op: 'approve', task });
        return t.assignments;
    };
    const render = () =>
        renderToStaticMarkup(
            createElement(TaskPage, {
                initialEvidence: true,
                t,
                s: s.snapshot(),
                now: Date.now(),
                act: async () => {},
                open: () => {},
                leave: () => {},
                answer: () => {},
            }),
        );
    const edit = (xs: Input[]) =>
        renderToStaticMarkup(
            createElement(AssignmentEditor, {
                t,
                s: s.snapshot(),
                xs,
                started: startedAssignments(t),
                issues: new Map(),
                set: () => {},
            }),
        );
    return { root, s, t, task, make, approve, render, edit };
}

test('only unstarted, running or resumable writers conflict; finished, superseded and overridden rows do not', () => {
    const a = input('new');
    const peers = [
        row('ready'),
        row('live', 'running'),
        row('quota', 'paused'),
        row('old', 'completed'),
        { ...row('waiting', 'completed'), gate: 'review' as const },
        row('stopped', 'stopped'),
        row('superseded', 'superseded'),
        row('failed', 'failed'),
        row('missing', 'missing'),
        { ...row('accepted', 'running'), doneBy: 'user' as const },
        { ...row('read'), permission: 'read' as const },
    ];
    const xs = [a, ...peers];
    expect(warnings(xs, a).map(m => m.args?.other)).toEqual(['ready', 'live', 'quota']);
    for (const ended of peers.slice(3)) expect(warnings(xs, ended)).toEqual([]);
    peers[1].dependsOn = ['ready'];
    peers[0].dependsOn = ['new'];
    expect(warnings(xs, a).map(m => m.args?.other)).toEqual(['quota']);
});

test('a new dispatch skips closed work; a retry checks its new attempt, not the failed one', () => {
    const { s, t, approve } = setup();
    const [a, b, c] = approve('A', 'B', 'C');
    a.attempts = [attempt('completed')];
    b.attempts = [attempt('failed')];
    s.tasks.launch(t, c, 'dispatch');
    expect(c.warningsMsg).toEqual([]);
    s.tasks.launch(t, b, 'redispatch');
    expect(b.warningsMsg?.map(m => m.args?.other)).toEqual(['C']);
    expect(cardWarnings('zh-TW', t, c, [t])).toContain(tr('warning.overlap', { other: 'B', path: 'docs/' }));
});

test('the board drops stale saved conflicts without rewriting either kind of record or losing unrelated notices', () => {
    const { t, approve, render } = setup();
    const [a, b] = approve('A', 'B2');
    a.attempts = [attempt('running')];
    b.attempts = [attempt('completed')];
    const stale = msg('warning.overlap', { other: b.key, path: 'docs/' });
    const notice = msg('warning.extraOriginal', { path: 'E:/notes/file' });
    a.warningsMsg = [stale, notice];
    a.warnings = a.warningsMsg.map(m => say('zh-TW', m));
    const before = structuredClone(a);
    expect(render()).not.toContain(say('zh-TW', stale));
    expect(render()).toContain(say('zh-TW', notice));
    expect(a).toEqual(before);
    delete a.warningsMsg;
    for (const lang of languages) {
        a.warnings = [say(lang, stale), 'Keep this notice'];
        expect(cardWarnings(lang, t, a, [t])).toEqual(['Keep this notice']);
    }
    b.attempts.push(attempt('running'));
    expect(render()).toContain(say('zh-TW', stale));
    t.maxParallel = 1;
    current(b)!.status = 'paused';
    expect(render()).not.toContain(say('zh-TW', stale));
});

test('cross-task conflicts come from the current project and running peer, not a stored title or a reused key', () => {
    const { t, approve } = setup();
    const [a] = approve('A');
    a.attempts = [attempt('running')];
    const b = row('A', 'running');
    const q = { ...t, id: 'q', title: 'Other/task', assignments: [b] };
    const tasks = [t, q, { ...q, id: 'else', project: 'else' }];
    a.warningsMsg = warnings(t.assignments, a, t, tasks);
    expect(a.warningsMsg).toHaveLength(1);
    q.title = 'Renamed';
    expect(cardWarnings('en', t, a, tasks)).toEqual(['May write docs/ at the same time as Renamed/A']);
    current(b)!.status = 'completed';
    expect(cardWarnings('en', t, a, tasks)).toEqual([]);
});

test('editing uses live one-line history after the editable batch and preserves hidden checked dependencies', () => {
    const { t, make, approve, edit } = setup();
    const [a, b] = approve('A', 'B');
    a.attempts = [attempt('running')];
    b.attempts = [attempt('running')];
    const xs = [...structuredClone(t.assignments), make('C', { dependsOn: ['A'] })];
    current(a)!.status = 'completed';
    const html = edit(xs);
    expect(html.match(/<fieldset/g)).toHaveLength(1);
    expect(html.match(/<details class="draft-started"/g)).toHaveLength(2);
    expect(html.indexOf('data-testid="batch-access"')).toBeLessThan(html.indexOf('<fieldset'));
    const [editor, history] = html.split('class="draft-history"');
    expect(history).toMatch(/data-key="A"><summary>.*Work A.*完成.*<\/summary>/);
    expect(history).not.toMatch(/<input|<textarea|<select|<details[^>]* open/);
    expect(history).toContain(a.brief);
    expect(editor).toContain(tr('task.completedDependencies', { n: 1, total: 1 }));
    expect(editor).not.toContain('>A</label>');
    expect(editor).toContain('>B</label>');
    expect(editor).toContain(tr('warning.overlap', { other: 'B', path: 'docs/' }));
    expect(xs[2].dependsOn).toEqual(['A']);
    // A new duplicate must not lock itself just by typing the key of an older row.
    expect(edit([...t.assignments, make('A')])).toContain('<fieldset');
});

test('a peer finishing while the editor is open clears its warning without reopening the editor', () => {
    const { t, approve, make, edit } = setup();
    const [old] = approve('A');
    old.attempts = [attempt('running')];
    const xs = [...structuredClone(t.assignments), make('B')];
    const note = tr('warning.overlap', { other: 'A', path: 'docs/' });
    expect(edit(xs)).toContain(note);
    current(old)!.status = 'completed';
    expect(edit(xs)).not.toContain(note);
});

test('rounds are allocated by the engine per approval, not by retries, edited fields or client input', () => {
    const { s, t, task, make, approve, root } = setup();
    const [a, b] = approve('A', 'B');
    a.attempts = [attempt('completed')];
    const c = { ...make('C'), round: 99 };
    s.tasks.command({ op: 'edit', task, from: 'second', assignments: [a, b, c, make('D')] });
    s.tasks.command({
        op: 'edit',
        task,
        assignments: t.assignments.map(x => (x.key === 'B' ? { ...x, title: 'Changed' } : x)),
    });
    s.tasks.command({ op: 'edit', task, assignments: [...t.assignments, make('E')] });
    expect(t.assignments.map(x => x.round)).toEqual([1, 1, 2, 2, 3]);
    expect(new Store(root).state.tasks[0].assignments.map(x => x.round)).toEqual([1, 1, 2, 2, 3]);
});

test('legacy grouping prefers the approved draft, then first starts rather than later retries', () => {
    const hour = 3600_000;
    const a = row('A', 'completed', 1),
        b = row('B', 'completed', hour),
        c = row('C', 'completed', hour + 1),
        d = row('D', 'completed', hour + 2),
        e = row('E', 'running', 2 * hour);
    c.attempts.push(attempt('completed', 5 * hour));
    const t: Pick<Task, 'draft' | 'assignments'> = {
        draft: { assignments: [a, b] },
        assignments: [a, b, c, d, e],
    };
    const before = structuredClone(t);
    expect(assignmentRounds(t).map(g => g.assignments.map(x => x.key))).toEqual([
        ['E'],
        ['C', 'D'],
        ['A', 'B'],
    ]);
    expect(t).toEqual(before);
    delete t.draft;
    expect(assignmentRounds(t).map(g => g.assignments.map(x => x.key))).toEqual([
        ['E'],
        ['B', 'C', 'D'],
        ['A'],
    ]);
});

test('only the newest batch with files opens; the board caps completed file pills while keeping all paths', () => {
    const { t, approve, render } = setup();
    const [a, b, c] = approve('A', 'B', 'C');
    a.attempts = [attempt('completed')];
    a.deliverables = Array.from({ length: 7 }, (_, i) => 'docs/' + i + '.md');
    const long = 'docs/' + 'folder/'.repeat(20) + 'summary.md';
    b.deliverables = [long];
    b.round = 2;
    c.round = 3;
    const html = render();
    const files = html.split('class="file-rounds"')[1].split('</section>')[0];
    expect(files.match(/<details[^>]*>/g)).toEqual([
        '<details open="" data-round="2">',
        '<details data-round="1">',
    ]);
    expect(files.match(/<li /g)).toHaveLength(8);
    expect(files).toContain('title="' + long + '"');
    const history = html.split('class="round-entry"');
    expect(history[3].match(/class="pill"/g)).toHaveLength(3);
    expect(history[2].match(/class="pill"/g)).toHaveLength(1);
    expect(html).toContain('class="pill-more">+4<');
    delete a.round;
    expect(render()).toContain(tr('board.estimatedRound', { n: 1 }));
    expect(t.assignments[0].deliverables).toHaveLength(7);
});

test('row errors stay on the right fieldset, including blank keys, duplicates, paths, cycles and missing prerequisites', () => {
    const { t, make, render } = setup();
    const assignments = [
        make('A'),
        make('A'),
        make(''),
        make('D', { dependsOn: ['absent'] }),
        make('E', { dependsOn: ['E'] }),
        make('F', { writeScope: ['../out'] }),
    ];
    t.draft = { assignments };
    const html = render();
    const cards = html
        .split('<fieldset')
        .slice(1)
        .map(x => x.split('</fieldset>')[0]);
    expect(cards[0]).not.toContain('role="alert"');
    for (const [i, label] of [
        tr('plan.duplicateKey'),
        tr('plan.keyTitleAndBriefMustBeNonempty'),
        tr('plan.missingDependency', { assignment: 'D', key: 'absent' }),
        tr('plan.dependencyCycle'),
        tr('plan.pathCannotEscapeTheProject'),
    ].entries()) {
        expect(cards[i + 1]).toContain('role="alert"');
        expect(cards[i + 1]).toContain(label);
    }
    expect(html.match(/role="alert"/g)).toHaveLength(5);
    expect(html).toContain(tr('task.jumpToError'));
    expect(validate([make('key', { title: 'x'.repeat(513) })], [assignments[0].island])[0].row).toBe(0);
});

test('filesystem-only draft errors carry their row; a whole-plan parse failure remains visible without rows', () => {
    const { t, task, s, make, root, render } = setup();
    fs.mkdirSync(path.join(root, 'folder'));
    s.tasks.command({ op: 'draft', task, assignments: [make('A'), make('B', { deliverables: ['folder'] })] });
    expect(t.draft?.problemsMsg?.[0].row).toBe(1);
    const cards = render().split('<fieldset').slice(1);
    expect(cards[0]).not.toContain('role="alert"');
    expect(cards[1].split('</fieldset>')[0]).toContain(tr('plan.expected.file'));
    t.draft = { assignments: [], problemsMsg: [msg('plan.jsonBlockNotFound')] };
    expect(render()).toContain(tr('plan.jsonBlockNotFound'));
});

test('a single increment stays pending while halted; only explicit resume dispatches the new assignment', () => {
    const { s, t, task, make, approve, render, root } = setup();
    const [a] = approve('A');
    a.attempts = [attempt('completed')];
    s.tasks.command({ op: 'halt', task });
    t.autoDispatch = true;
    const launch = vi.spyOn(s.tasks, 'launch');
    s.tasks.command({
        op: 'autosave',
        task,
        phase: 'active',
        revision: t.planRevision!,
        assignments: [a, make('B', { dependsOn: ['A'] })],
        excluded: [],
    });
    expect(new Store(root).state.tasks[0].assignments).toHaveLength(1);
    expect(render()).toContain(tr('task.pendingPlan'));
    expect(launch).not.toHaveBeenCalled();
    s.tasks.command({ op: 'confirmPlan', task, phase: 'active', revision: t.planRevision!, full: [] });
    expect(t.halted).toBeDefined();
    expect(t.assignments[0]).toBe(a);
    expect(t.assignments[1].round).toBe(2);
    expect(launch).not.toHaveBeenCalled();
    const html = render();
    expect(html).toContain('data-testid="round-log"');
    expect(html).toContain(tr('board.round', { n: 2 }));
    expect(html).toContain(tr('task.roundUsage'));
    s.tasks.command({ op: 'unhalt', task });
    expect(launch).toHaveBeenCalledTimes(1);
    expect(launch.mock.calls[0][1].key).toBe('B');
    expect(a.attempts).toHaveLength(1);
});

test('round usage counts each thread once and keeps corrections and missing replies in their own round', () => {
    const { s, t, approve, render } = setup();
    const [a, b] = approve('A', 'B');
    a.attempts = [
        { ...attempt('completed'), thread: 'a', turns: ['first'] },
        { ...attempt('completed'), thread: 'a', turns: ['second'] },
    ];
    b.attempts = [{ ...attempt('completed'), thread: 'b', turns: ['third'] }];
    b.round = 2;
    s.db.logs.a = [
        { seq: 1, at: 1, threadId: 'a', turnId: 'first', kind: 'usage', data: { scope: 'live', input: 8 } },
        { seq: 2, at: 2, threadId: 'a', turnId: 'first', kind: 'usage', data: { scope: 'final', input: 20 } },
        {
            seq: 3,
            at: 3,
            threadId: 'a',
            turnId: 'second',
            kind: 'usage',
            data: { scope: 'final', output: 7 },
        },
        {
            seq: 4,
            at: 4,
            threadId: 'a',
            turnId: 'second',
            kind: 'message.done',
            data: { text: 'Result A', role: 'assistant' },
        },
    ];
    s.db.logs.b = [
        { seq: 1, at: 1, threadId: 'b', turnId: 'third', kind: 'turn.ended', data: { status: 'completed' } },
    ];
    const groups = render().split('data-testid="round-log"')[1].split('</section>')[0].split('</details>');
    expect(groups[0]).toContain(tr('relay.notReported'));
    expect(groups[0]).not.toContain('Result A');
    expect(groups[1]).toContain('27');
    expect(groups[1]).toContain('Result A');
});
