import { taskCatalog } from '../fixtures/effort-catalog';
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store } from '../../src/main/store';
import { inspectFile } from '../../src/main/task-engine';
import { TaskPage } from '../../src/renderer/task-page';
import { languages, setLanguage, tr } from '../../src/shared/i18n';
import {
    cleanPath,
    covers,
    current,
    fresh,
    parsePlan,
    startedAssignments,
    validate,
    validationRows,
    warnings,
    type Input,
} from '../../src/shared/tasks';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const synthetic = { id: 'i', provider: 'codex' as const, model: '' };
const catalog = { i: [{ model: 'fixture', default: true, efforts: ['high'] }] };
const slash = (s: string) => s.replaceAll('\\', '/');
const block = (a: Input) => '```json\n' + JSON.stringify({ assignments: [a] }) + '\n```';
const input = (island: string, p: string): Input => ({
    ...fresh(island),
    title: 'Write notes',
    brief: 'Deliver the notes',
    writeScope: [p],
    deliverables: [p],
});

test('drive roots match on component boundaries, preserve the registered spelling and support both separators', () => {
    const dirs = ['E:\\Shared Notes\\', 'D:/Elsewhere'];
    const p = 'e:\\SHARED NOTES\\draft/../Final.md';
    expect(cleanPath(p, true, dirs)).toBe('E:/Shared Notes/Final.md');
    expect(cleanPath('E:/shared notes/', false, dirs)).toBe('E:/Shared Notes/');
    expect(cleanPath('docs\\a/../b.md', true, dirs)).toBe('docs/b.md');
    expect(cleanPath('/data/Notes/a.md', true, ['/data/Notes'])).toBe('/data/Notes/a.md');
    expect(() => cleanPath('/data/notes/a.md', true, ['/data/Notes'])).toThrow();
    const a = input(synthetic.id, p);
    expect(validate([a], [synthetic], dirs, undefined, catalog)).toEqual([]);
    expect(parsePlan(block(a), [synthetic], dirs, undefined, catalog).problems).toEqual([]);
    expect(parsePlan(block(a), [synthetic], [], undefined, catalog).problems).toHaveLength(2);
    expect(validate([a], [synthetic], undefined, undefined, catalog)).toHaveLength(2);
    expect(validate([a], [synthetic], [], undefined, catalog)).toHaveLength(2);
    expect(() => cleanPath(p, true)).toThrow();
    expect(() => cleanPath('/data/file', true, [''])).toThrow();
    expect(covers('e:/SHARED notes/', 'E:\\Shared Notes\\sub\\x')).toBe(true);
    expect(covers('e:/Shared Notes', 'E:/Shared Notes-old/x')).toBe(false);
    expect(covers('notes/', 'E:/notes/x')).toBe(false);
    const b = { ...a, key: 'B', writeScope: ['E:/shared notes/'] };
    expect(warnings([a, b], a).map(m => m.code)).toEqual(['warning.extraOriginal', 'warning.overlap']);
    expect(warnings([a, { ...b, dependsOn: ['A'] }], a).map(m => m.code)).toEqual(['warning.extraOriginal']);
});

test('a grant never enables other roots, escapes, globbing, streams, devices or directory deliverables', () => {
    const dirs = ['E:/Notes', 'E:/Notes/Nested', 'D:/Other'];
    for (const p of [
        'E:/Notes2/file',
        'C:/Notes/file',
        'E:Notes/file',
        '/Notes/file',
        '\\\\host\\share\\x',
        '//?/E:/Notes/file',
        '//./E:/Notes/a',
        'E:/Notes/../Notes/a',
        'E:/Notes/Nested/../a',
        'E:/Notes/a/../../out',
        'E:/Notes/../out',
        '../Notes/a',
        'E:/Notes/*.md',
        'E:/Notes/x?',
        'E:/Notes/[ab]',
        'E:/Notes/name:stream',
        'E:/Notes/C:/other',
        'E:/Notes/con.txt',
        'E:/Notes/NuL',
        'E:/Notes/PRN /a',
        'E:/Notes/COM1.log',
        'E:/Notes/lpt9/x',
        'E:/Notes/bad./x',
        'E:/Notes/.. /x',
        'E:/Notes/a\0b',
        ' E:/Notes/a',
        'E:/Notes/a ',
    ]) {
        expect(() => cleanPath(p, false, dirs), p).toThrow();
        expect(validate([input('i', p)], [synthetic], dirs, undefined, catalog), p).toHaveLength(2);
    }
    for (const p of ['E:/Notes', 'E:/Notes/', 'E:/Notes/sub/', 'E:/Notes/sub/.', 'E:/Notes/sub/..'])
        expect(() => cleanPath(p, true, dirs), p).toThrow();
});

const frame = {};
let service: Service | undefined;
afterEach(() => {
    service?.close();
    service = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    setLanguage('zh-TW');
});
function setup() {
    const dir = tempDir(path.resolve('.cache/test/task-paths-'));
    const mkdir = (name: string) => {
        const folder = path.join(dir, name);
        fs.mkdirSync(folder);
        return fs.realpathSync.native(folder);
    };
    const root = mkdir('project'),
        extra = mkdir('Extra Notes'),
        outside = mkdir('outside');
    vi.stubEnv('COOPLAND_DATA', dir);
    const db = new Store(dir);
    db.settings.checkpoints.enabled = false;
    const s = new Service(
        db,
        () => {},
        undefined,
        undefined,
        () => frame,
    );
    taskCatalog(s);
    service = s;
    const project = s.project(root),
        island = db.settings.islands[0].id;
    s.setExtraFolders(project, [extra]);
    s.pool.set(island, { async send() {}, async stop() {}, close() {} });
    const task = s.tasks.command({ op: 'create', project, island, title: 'Paths', goal: 'Notes' }) as string;
    const t = s.tasks.task(task);
    t.autoDispatch = t.reportToCoordinator = false;
    const file = path.join(extra, 'report.md');
    const a = input(island, file);
    const draft = (x: Input = a) => {
        s.tasks.command({ op: 'draft', task, assignments: [x] });
        return t.draft!.problems;
    };
    const approve = () => {
        s.tasks.command({ op: 'approve', task });
        return t.assignments[0];
    };
    const render = () =>
        renderToStaticMarkup(
            createElement(TaskPage, {
                initialEvidence: true,
                t,
                s: s.snapshot(),
                now: Date.now(),
                open: () => {},
                act: async () => {},
                answer: () => {},
                leave: () => {},
            }),
        );
    return { s, t, a, file, project, root, extra, outside, mkdir, draft, approve, render };
}

test('only the task project grants access; the planner, repair and subsequent round use its current folders', () => {
    const { s, t, a, extra, outside, project, draft, approve, mkdir } = setup();
    const other = mkdir('other');
    s.setExtraFolders(s.project(outside), [other]);
    const send = vi.spyOn(s, 'send').mockReturnValue('turn');
    for (const lang of languages) {
        setLanguage(lang);
        s.tasks.command({ op: 'plan', task: t.id });
        const prompt = send.mock.calls.at(-1)![1];
        expect(prompt).toContain(JSON.stringify([slash(extra)]));
        expect(prompt).not.toContain('{extra}');
        expect(prompt).not.toContain(slash(other));
        expect(prompt).toMatch(/worktree/i);
        expect(prompt).toContain('writeScope');
        t.coordinator!.planning = false;
    }
    setLanguage('zh-TW');
    const thread = s.thread(t.coordinator!.thread!);
    const reply = (turnId: string) => {
        s.db.logs[thread.id] = [
            {
                kind: 'message.done',
                seq: 1,
                at: 1,
                threadId: thread.id,
                turnId,
                data: { role: 'assistant', text: block(a) },
            },
            { kind: 'turn.ended', seq: 2, at: 2, threadId: thread.id, turnId, data: { status: 'completed' } },
        ];
    };
    s.tasks.command({ op: 'repair', task: t.id });
    expect(send.mock.calls.at(-1)![1]).toContain(slash(extra));
    reply('one');
    s.tasks.event(thread, 'one', 'turn.ended', { status: 'completed' });
    expect(t.draft!.problems).toEqual([]);
    expect(draft({ ...a, writeScope: [path.join(other, 'x')] })).toHaveLength(1);
    expect(draft()).toEqual([]);
    approve();
    reply('two');
    expect(s.tasks.nextPlan(t.id).problems).toEqual([]);
    s.setExtraFolders(project, []);
    expect(s.tasks.nextPlan(t.id).problems).toHaveLength(2);
});

test('registering a folder clears its saved membership error but not a real filesystem error', () => {
    const { s, t, a, file, extra, project, draft, render } = setup();
    vi.stubGlobal('window', {});
    s.setExtraFolders(project, []);
    expect(draft()).toHaveLength(2);
    expect(render()).toContain(tr('plan.useAProjectRelativePath'));
    s.setExtraFolders(project, [extra]);
    expect(render()).not.toContain('role="alert"');
    expect(t.draft?.problems).toHaveLength(2); // Live preview did not write back to the engine.
    expect(draft()).toEqual([]);
    s.setExtraFolders(project, []);
    expect(render()).toContain(tr('plan.useAProjectRelativePath'));
    s.setExtraFolders(project, [extra]);
    fs.mkdirSync(file);
    expect(draft(a)).toHaveLength(1);
    expect(render()).toContain(tr('plan.expected.file'));
});

test('the real draft and pending and running cards show the original-location warning, including with isolation', async () => {
    const { s, t, a, file, draft, approve, render } = setup();
    vi.stubGlobal('window', {});
    expect(draft({ ...a, deliverables: ['Z:/other'] })).toHaveLength(1);
    expect(render()).toContain('role="alert"');
    expect(() => approve()).toThrow(tr('plan.useAProjectRelativePath'));
    expect(draft({ ...a, isolate: true })).toEqual([]);
    await s.authority.attachPanel().command(frame, {
        action: 'environment',
        task: t.id,
        revision: t.planRevision ?? 0,
        capability: 'git',
        state: 'available',
        confirmed: true,
    });
    const html = render();
    expect(html).toContain(tr('warning.extraOriginal', { path: file }));
    expect(html).not.toContain('role="alert"');
    const actions = [...html.matchAll(/<button\b([^>]*)>([^<]*)/g)].filter(([, , label]) =>
        label.startsWith(tr('task.approveAndDispatch')),
    );
    expect(actions).toHaveLength(1);
    expect(actions[0][1]).toContain('type="button"');
    expect(actions[0][1]).toContain('class="primary"');
    expect(actions[0][1]).not.toMatch(/\bdisabled\b/);
    const assignment = approve();
    const notice = tr('warning.extraOriginal', { path: slash(file) });
    expect(render()).toContain('<p class="warning">' + notice + '</p>');
    expect(s.tasks.prompt(t, assignment)).toContain(notice);
    expect(() =>
        s.tasks.command({ op: 'edit', task: t.id, assignments: [{ ...a, writeScope: ['Z:/other'] }] }),
    ).toThrow();
    s.tasks.command({
        op: 'edit',
        task: t.id,
        assignments: [{ ...a, writeScope: ['docs/'], deliverables: [] }],
    });
    expect(render()).not.toContain(notice);
    s.tasks.command({ op: 'edit', task: t.id, assignments: [a] });
    s.tasks.launch(t, t.assignments[0], 'dispatch');
    expect(render()).toContain(notice);
});

test('worktree-relative and extra outputs use different roots for freshness, result and summary signatures', async () => {
    const { s, t, a, file, root, extra, mkdir, draft, approve } = setup();
    const folder = mkdir('worktree');
    expect(
        draft({ ...a, isolate: true, writeScope: ['local.md', file], deliverables: ['local.md', file] }),
    ).toEqual([]);
    await s.authority.attachPanel().command(frame, {
        action: 'environment',
        task: t.id,
        revision: t.planRevision ?? 0,
        capability: 'git',
        state: 'available',
        confirmed: true,
    });
    const assignment = approve();
    assignment.worktree = {
        root: folder,
        folder,
        top: root,
        branch: 'a',
        base: 'base',
        createdAt: 1,
        state: 'active',
    };
    fs.writeFileSync(path.join(root, 'local.md'), 'wrong');
    fs.writeFileSync(path.join(folder, 'report.md'), 'wrong');
    const files = () => s.tasks.files(t.id, assignment.id);
    expect(files()).toEqual([false, false]);
    const thread = s.tasks.launch(t, assignment, 'dispatch');
    fs.writeFileSync(file, 'original');
    expect(files()).toEqual([false, true]);
    const mtime = fs.statSync(file).mtimeMs;
    expect(inspectFile(folder, file, mtime, [extra])).toBe(true);
    expect(inspectFile(folder, file, mtime + 1, [extra])).toBe(false);
    expect(inspectFile(folder, file)).toBe(false);
    if (process.platform === 'win32') expect(inspectFile(folder, file.toUpperCase(), 0, [extra])).toBe(true);
    fs.writeFileSync(path.join(folder, 'local.md'), 'right');
    current(assignment)!.since = mtime - 1000;
    s.active.get(thread)!.n.end('completed');
    expect(current(assignment)?.status).toBe('completed');
    expect(files()).toEqual([true, true]);
    expect(s.tasks.result(t, assignment, false)).toContain(
        tr('prompt.file', { path: slash(file), status: tr('engine.present') }),
    );
    const outcome = s.tasks.outcome(t);
    fs.utimesSync(file, new Date(), new Date(mtime + 5000));
    expect(s.tasks.outcome(t)).not.toBe(outcome);
});

test('removal blocks draft approval and queued dispatch without creating a thread or falling back to the project', () => {
    const { s, t, a, file, project, draft, approve } = setup();
    fs.writeFileSync(file, 'exists');
    expect(draft()).toEqual([]);
    s.setExtraFolders(project, []);
    expect(() => approve()).toThrow(tr('plan.useAProjectRelativePath'));
    expect(draft()).toHaveLength(2);
    s.setExtraFolders(project, [path.dirname(file)]);
    expect(draft({ ...a, deliverables: [] })).toEqual([]);
    const assignment = approve();
    s.setExtraFolders(project, []);
    const send = vi.spyOn(s, 'send');
    t.autoDispatch = true;
    s.tasks.advance(t);
    expect(current(assignment)).toMatchObject({ status: 'failed', thread: '' });
    expect(current(assignment)?.error).toContain(slash(file));
    expect(() => s.tasks.launch(t, assignment, 'redispatch')).toThrow();
    expect(send).not.toHaveBeenCalled();
});

test('revoking access in flight marks an existing output missing at acceptance and prevents retry', () => {
    const { s, t, file, project, draft, approve } = setup();
    draft();
    const assignment = approve();
    const thread = s.tasks.launch(t, assignment, 'dispatch');
    fs.writeFileSync(file, 'exists');
    expect(s.tasks.files(t.id, assignment.id)).toEqual([true]);
    const outcome = s.tasks.outcome(t);
    s.setExtraFolders(project, []);
    expect(s.tasks.outcome(t)).not.toBe(outcome);
    s.active.get(thread)!.n.end('completed');
    expect(current(assignment)?.status).toBe('missing');
    expect(s.tasks.files(t.id, assignment.id)).toEqual([false]);
    expect(s.tasks.result(t, assignment, false)).toContain(tr('relay.missing'));
    expect(() => s.tasks.launch(t, assignment, 'continue')).toThrow();
    const next = { ...input(assignment.island, 'next.md'), key: 'B', dependsOn: [assignment.key] };
    const live = (x: Input) =>
        validate(
            validationRows([assignment, x], startedAssignments(t)),
            s.db.settings.islands,
            [],
            undefined,
            s.models,
        );
    expect(live(next)).toEqual([]);
    expect(live({ ...next, deliverables: [file] })).toHaveLength(1);
    const edit = (first: Input, second: Input) =>
        s.tasks.command({ op: 'edit', task: t.id, assignments: [first, second] });
    expect(() => edit({ ...assignment, writeScope: ['new'] }, next)).toThrow();
    expect(() => edit(assignment, { ...next, deliverables: [file] })).toThrow();
    edit(assignment, next);
    expect(t.assignments[0].deliverables).toEqual([slash(file)]);
    expect(s.tasks.files(t.id, assignment.id)).toEqual([false]);
    expect(() => s.tasks.launch(t, t.assignments[0], 'continue')).toThrow();
});

const link = (target: string, name: string) =>
    fs.symlinkSync(target, name, process.platform === 'win32' ? 'junction' : 'dir');
test('realpath checks project and extra links, including missing descendants, before approval and at acceptance', () => {
    const { root, extra, outside, draft, a } = setup();
    fs.writeFileSync(path.join(outside, 'x'), 'outside');
    for (const dir of [root, extra]) {
        link(outside, path.join(dir, 'exit'));
        const p = dir === root ? 'exit' : path.join(extra, 'exit');
        expect(inspectFile(root, p + '/x', 0, [extra])).toBe(false);
        expect(draft({ ...a, writeScope: [p + '/new/y'], deliverables: [p + '/x'] })).toHaveLength(2);
    }
    fs.mkdirSync(path.join(extra, 'sub'));
    fs.writeFileSync(path.join(extra, 'sub/x'), 'inside');
    link(path.join(extra, 'sub'), path.join(extra, 'ok'));
    expect(inspectFile(root, path.join(extra, 'ok/x'), 0, [extra])).toBe(true);
    expect(draft({ ...a, writeScope: [path.join(extra, 'ok/new/y')] })).toEqual([]);
    expect(draft({ ...a, deliverables: [path.join(extra, 'sub')] })).toHaveLength(1);
    link(path.join(outside, 'missing'), path.join(extra, 'broken'));
    expect(draft({ ...a, writeScope: [path.join(extra, 'broken/new')] })).toHaveLength(1);
});

test('a replaced registration cannot grant a different directory, even after approval', () => {
    const { root, extra, outside, s, t, file, draft, approve } = setup();
    draft();
    const assignment = approve();
    fs.renameSync(extra, extra + '-old');
    expect(() => s.tasks.launch(t, assignment, 'dispatch')).toThrow();
    fs.writeFileSync(path.join(outside, path.basename(file)), 'wrong');
    link(outside, extra);
    expect(inspectFile(root, file, 0, [extra])).toBe(false);
    expect(() => s.tasks.launch(t, assignment, 'dispatch')).toThrow(tr('plan.pathCannotEscapeTheProject'));
});

test('an intermediate link created after approval cannot redirect a previously valid output', () => {
    const { s, t, a, extra, outside, draft, approve } = setup();
    const folder = path.join(extra, 'new');
    const p = path.join(folder, 'out.md');
    expect(draft({ ...a, writeScope: [folder], deliverables: [p] })).toEqual([]);
    const assignment = approve();
    fs.writeFileSync(path.join(outside, 'out.md'), 'wrong');
    link(outside, folder);
    expect(() => s.tasks.launch(t, assignment, 'dispatch')).toThrow(tr('plan.pathCannotEscapeTheProject'));
    expect(s.tasks.files(t.id, assignment.id)).toEqual([false]);
    expect(assignment.attempts).toHaveLength(0);
});
