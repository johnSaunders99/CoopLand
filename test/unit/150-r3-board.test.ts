import { act, createElement } from 'react';
import { Simulate } from 'react-dom/test-utils';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, test, expect, vi } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { Codex } from '../../src/main/providers/codex';
import { Claude } from '../../src/main/providers/claude';
import type { Run } from '../../src/main/providers/types';
import { fresh, current, status, done, type Command } from '../../src/shared/tasks';
import { reworkVersion, stageRework, type ReworkTask } from '../../src/shared/task-rework';
import { t } from '../../src/shared/i18n';
import { TaskPage } from '../../src/renderer/task-page';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let s: Service, board: ReworkTask, dir: string, task: string, island: string, root: Root | undefined;
let runs: Run[];
beforeEach(() => {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    dir = tempDir(path.resolve('.cache/test/150-r3-board-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    runs = [];
    const fakeSend = async (r: Run) => {
        r.beforePrompt!();
        r.thread.remote ??= uuid();
        r.accepted?.();
        runs.push(r);
    };
    vi.spyOn(Codex.prototype, 'send').mockImplementation(fakeSend);
    vi.spyOn(Claude.prototype, 'send').mockImplementation(fakeSend);
    const db = new Store(dir);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    s = new Service(db, () => {});
    island = db.settings.islands.find(x => x.provider === 'codex')!.id;
    s.models[island] = [{ model: 'alpha', default: true, efforts: ['high'] }];
    const project = s.project(dir);
    task = s.taskCommand({ op: 'create', title: 'Board', goal: 'Verify', project }) as string;
    board = s.tasks.task(task);
    board.autoDispatch = false;
    board.maxParallel = 2;
    board.reportToCoordinator = false;
    const assignments = ['A', 'B', 'QA', 'PACK', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'].map((key, i) => ({
        ...fresh(island, key),
        title: 'Work ' + key,
        brief: 'Prior instructions',
        model: 'alpha',
        dependsOn: [[], ['A'], ['B'], ['QA']][i] ?? [],
        writeScope: ['src/' + key],
        deliverables: key === 'PACK' ? ['release.ok'] : [],
    }));
    s.taskCommand({ op: 'draft', task, assignments });
    s.taskCommand({ op: 'approve', task });
    for (const a of board.assignments) {
        const thread = s.thread(
            s.create(project, island, { model: 'alpha', permission: 'ask', effort: 'high' }),
        );
        thread.task = task;
        thread.assignment = a.id;
        a.attempts.push({
            id: uuid(),
            n: 1,
            startedAt: Date.now() - 5000,
            endedAt: Date.now() - 1000,
            kind: 'dispatch',
            thread: thread.id,
            turns: [uuid()],
            status: a.key === 'PACK' ? 'missing' : 'completed',
        });
    }
    board.autoDispatch = true;
    db.save();
});
afterEach(async () => {
    if (root) await act(async () => root?.unmount());
    root = undefined;
    s?.close();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});
const id = (i: number) => board.assignments[i].id;
const selection = () => ({
    fix: [id(0), id(1)],
    recheck: [id(2)],
    reason: 'Check the output',
    version: reworkVersion(board),
});
const stage = (p = selection()) => s.taskCommand(stageRework(board, p));
const confirm = (full: string[] = []) =>
    s.taskCommand({ op: 'confirmPlan', task, phase: 'active', revision: board.planRevision!, full });
const save = () =>
    s.taskCommand({
        op: 'autosave',
        phase: 'active',
        task,
        assignments: structuredClone(board.roundDraft!),
        excluded: [],
        revision: board.planRevision!,
    });
async function finish() {
    runs.at(-1)!.n.end('completed');
    await new Promise<void>(resolve => setImmediate(resolve));
}

test('source revision, attempt, duplicates, unrelated checks, capacity and existing drafts fail closed', () => {
    const p = selection();
    expect(() => stage({ ...p, fix: [id(0), id(0)] })).toThrow();
    expect(() => stage({ ...p, recheck: [id(4)] })).toThrow();
    expect(() => stage({ ...p, fix: [id(3)] })).toThrow();
    expect(() => stage({ ...p, reason: ' ' })).toThrow();
    const prior = stageRework(board, p);
    board.planRevision!++;
    expect(() => s.taskCommand(prior)).toThrow();
    current(board.assignments[0])!.turns.push(uuid());
    expect(() => stage(p)).toThrow();
    expect(board.roundDraft).toBeUndefined();
    stage();
    const pending = structuredClone(board.roundDraft);
    expect(() => stage()).toThrow();
    expect(board.roundDraft).toEqual(pending);
    current(board.assignments[1])!.turns.push(uuid());
    expect(() => confirm()).toThrow();
    s.taskCommand({ op: 'cancelRound', task, revision: board.planRevision! });
    expect(board.reworkDraft).toBeUndefined();
    while (board.assignments.length < 128)
        board.assignments.push({ ...board.assignments[0], id: uuid(), key: uuid() });
    expect(() => stage()).toThrow();
    expect(board.roundDraft).toBeUndefined();
    expect(runs).toHaveLength(0);
});

test('scope conflicts, changed dependencies, removed models and unconfirmed full cannot dispatch', () => {
    board.assignments[0].permission = 'full';
    stage({ ...selection(), fix: [id(0), id(4)] });
    const draft = () => board.roundDraft!.slice(12);
    expect(draft()[0].permission).toBe('ask');
    draft()[2].writeScope = ['src/A/file.ts'];
    save();
    expect(() => confirm()).toThrow(t('zh-TW', 'warning.overlap', { other: 'C-R2', path: 'src/A' }));
    draft()[2].writeScope = ['src/new'];
    draft()[0].permission = 'full';
    save();
    expect(() => confirm()).toThrow();
    expect(() =>
        s.taskCommand({ op: 'edit', task, revision: board.planRevision, assignments: board.roundDraft! }),
    ).toThrow();
    const full = [draft()[0].key];
    draft()[0].model = 'removed';
    save();
    expect(() => confirm(full)).toThrow(t('zh-TW', 'roundTool.catalog'));
    draft()[0].model = 'alpha';
    draft().find(x => x.key === 'QA-Q2')!.dependsOn = [];
    save();
    expect(() => confirm(full)).toThrow();
    expect(board.assignments).toHaveLength(12);
    expect(runs).toHaveLength(0);
});

test('a missing release artifact blocks packaging; continue keeps the same thread', async () => {
    const qa = board.assignments[2],
        pack = board.assignments[3];
    current(pack)!.status = 'completed';
    pack.deliverables = [];
    qa.writeScope.push('release.ok');
    qa.deliverables = ['release.ok'];
    fs.writeFileSync(path.join(dir, 'release.ok'), 'old');
    fs.utimesSync(path.join(dir, 'release.ok'), new Date(Date.now() - 2000), new Date(Date.now() - 2000));
    stage({ ...selection(), fix: [qa.id], recheck: [pack.id] });
    confirm();
    await finish();
    const [check, downstream] = board.assignments.slice(12);
    expect(status(board, check)).toBe('missing');
    expect(status(board, downstream)).toBe('blocked');
    expect(runs).toHaveLength(1);
    const thread = current(check)!.thread;
    s.taskCommand({ op: 'action', task, assignment: check.id, action: 'continue' });
    expect(runs[1].thread.id).toBe(thread);
    await finish();
    expect(status(board, downstream)).toBe('blocked');
});

test('review-gated work still uses the original revise path', async () => {
    stage({ ...selection(), fix: [id(0)], recheck: [] });
    board.roundDraft!.at(-1)!.gate = 'review';
    save();
    confirm();
    await finish();
    const row = board.assignments.at(-1)!;
    expect(status(board, row)).toBe('review');
    s.taskCommand({ op: 'action', task, assignment: row.id, action: 'revise', message: 'Fix this' });
    expect(runs[1].thread.id).toBe(runs[0].thread.id);
    expect(current(row)?.kind).toBe('revise');
});

test('an explicit pass stays with the original version across restart and is never a new grant', () => {
    const a = board.assignments[0];
    a.gate = 'review';
    a.permission = 'full';
    a.allowCommands = current(a)!.id;
    s.taskCommand({ op: 'action', task, assignment: a.id, action: 'pass', message: 'Accepted v1' });
    const original = structuredClone(a);
    stage({ ...selection(), fix: [a.id], recheck: [] });
    const saved = structuredClone(board.reworkDraft);
    s.close();
    s = new Service(new Store(dir), () => {});
    s.models[island] = [{ model: 'alpha', default: true, efforts: ['high'] }];
    board = s.tasks.task(task);
    expect(board.reworkDraft).toEqual(saved);
    expect(runs).toHaveLength(0);
    confirm();
    expect(board.assignments[0]).toEqual(original);
    const added = board.assignments.at(-1)!;
    expect(added.permission).toBe('ask');
    expect(added.gate).toBe('review');
    expect(added.allowCommands).toBeUndefined();
    expect(added.doneBy).toBeUndefined();
    expect(current(added)?.decisions).toBeUndefined();
    expect(board.reworkLinks![0].version).toBe(current(original)!.reviewVersion);
    expect(runs).toHaveLength(1);
});

test('files changing in review invalidate an automatic source and never alter its old row', () => {
    const a = board.assignments[0];
    a.deliverables = ['out.txt'];
    const file = path.join(dir, 'out.txt');
    fs.writeFileSync(file, 'v1');
    const old = structuredClone(a);
    stage();
    fs.writeFileSync(file, 'changed');
    expect(() => confirm()).toThrow();
    expect(board.assignments[0]).toEqual(old);
    expect(board.reworkDraft).toBeDefined();
    expect(runs).toHaveLength(0);
});

test('catalog withdrawal after approval cannot silently change a queued route', () => {
    board.autoDispatch = false;
    stage();
    confirm();
    expect(runs).toHaveLength(0);
    s.models[island] = [];
    board.autoDispatch = true;
    s.tasks.advance(board);
    expect(runs).toHaveLength(0);
    expect(status(board, board.assignments[12])).toBe('failed');
    expect(status(board, board.assignments[13])).toBe('blocked');
});

test.each([false, true])(
    'default Claude high: compatibility without a catalog, reject explicit exclusion then renew (listed=%s)',
    listed => {
        const key = s.db.settings.islands.find(i => i.provider === 'claude')!.id;
        const assignments = [{ ...fresh(key), title: 'Check', brief: 'Check' }];
        expect(assignments[0].effort).toBe('high');
        const tid = s.taskCommand({
            op: 'create',
            project: board.project,
            title: 'Control',
            goal: 'Control',
        }) as string;
        const task = s.tasks.task(tid);
        task.autoDispatch = false;
        s.taskCommand({ op: 'draft', task: tid, assignments });
        const approve = () => s.taskCommand({ op: 'approve', task: tid });
        expect(s.models[key] ?? []).toHaveLength(0);
        if (listed) {
            s.models[key] = [{ model: 'synthetic', default: true, efforts: ['low'] }];
            expect(() => approve()).toThrow(t('zh-TW', 'relay.selectedModelDoesNotSupportThisEffort'));
            expect(task.assignments).toHaveLength(0);
            s.models[key] = [{ model: 'synthetic', default: true, efforts: ['high'] }];
        }
        approve();
        expect(task.assignments[0].effort).toBe('high');
        expect(runs).toHaveLength(0);
    },
);

// Minimal ReactDOM host: keep the committed tree and button events, no layout or canvas painting.
class Host extends EventTarget {
    ownerDocument = document;
    namespaceURI = 'http://www.w3.org/1999/xhtml';
    style = { setProperty() {} };
    dataset = {};
    attrs: Record<string, string> = {};
    childNodes: Host[] = [];
    parentNode: Host | null = null;
    clientWidth = 1280;
    clientHeight = 800;
    nodeValue = '';
    constructor(
        readonly tagName: string,
        readonly nodeType = 1,
    ) {
        super();
    }
    get nodeName() {
        return this.tagName;
    }
    get options() {
        return this.childNodes;
    }
    get firstChild(): Host | null {
        return this.childNodes[0] ?? null;
    }
    get lastChild(): Host | null {
        return this.childNodes.at(-1) ?? null;
    }
    get textContent(): string {
        return this.nodeValue + this.childNodes.map(n => n.textContent).join('');
    }
    set textContent(text: string) {
        for (const child of this.childNodes) child.parentNode = null;
        this.childNodes = [];
        this.nodeValue = text;
    }
    appendChild(n: Host) {
        this.insertBefore(n, null);
    }
    insertBefore(n: Host, before: Host | null) {
        n.parentNode?.removeChild(n);
        this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n);
        n.parentNode = this;
    }
    removeChild(n: Host) {
        if (n.parentNode === this) n.parentNode = null;
        this.childNodes = this.childNodes.filter(x => x !== n);
    }
    setAttribute(k: string, v: string) {
        this.attrs[k] = String(v);
    }
    removeAttribute(k: string) {
        delete this.attrs[k];
    }
    getAttribute(k: string) {
        return this.attrs[k] ?? null;
    }
    getContext() {
        // Only town-draw is mocked; let the park's visible-scene clock run.
        return this.attrs['data-testid'] === 'town-map' ? {} : null;
    }
    querySelector() {
        return null;
    }
    querySelectorAll() {
        return [];
    }
    getBoundingClientRect() {
        return {};
    }
    focus() {}
    closest() {
        return null;
    }
    scrollIntoView() {}
    showModal() {}
    close() {}
    find(match: (n: Host) => boolean): Host | undefined {
        if (match(this)) return this;
        for (const child of this.childNodes) {
            const hit = child.find(match);
            if (hit) return hit;
        }
    }
    id(id: string) {
        return this.find(n => n.attrs['data-testid'] === id);
    }
    button(key: string) {
        return this.find(n => n.tagName === 'BUTTON' && n.textContent.includes(t('zh-TW', key)));
    }
}

test('mounted board: 11 done + 1 missing, open, cancel, stage two repairs and a downstream check, approve once', async () => {
    const open = vi.fn();
    const commands: Command[] = [];
    const api = {
        task: async (c: Command) => {
            commands.push(c);
            return s.taskCommand(c);
        },
        files: async (tid: string, aid: string) => s.tasks.files(tid, aid),
        worktree: { available: async () => false },
        refreshModels: async () => {},
    };
    const element = (tag: string) => new Host(tag.toUpperCase());
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('location', { hash: '' });
    vi.stubGlobal(
        'window',
        Object.assign(new EventTarget(), {
            coop: api,
            HTMLIFrameElement: class {},
            innerWidth: 1280,
            innerHeight: 800,
        }),
    );
    vi.stubGlobal(
        'document',
        Object.assign(new EventTarget(), {
            nodeType: 9,
            visibilityState: 'visible',
            getElementById: () => null,
            createElement: element,
            createElementNS: (_: string, tag: string) => element(tag),
            createTextNode: (nodeValue: string) => Object.assign(new Host('#text', 3), { nodeValue }),
        }),
    );
    Object.assign(document, { documentElement: element('html'), body: element('body') });
    vi.stubGlobal('devicePixelRatio', 1);
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }));
    for (const name of ['ResizeObserver', 'IntersectionObserver'])
        vi.stubGlobal(
            name,
            class {
                observe() {}
                disconnect() {}
            },
        );
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => (key === 'recent:worker' ? 'other' : null),
        setItem() {},
    });

    const host = new Host('DIV');
    const other = s.db.settings.islands.find(i => i.provider === 'claude')!.id;
    s.models[other] = [{ model: 'alpha', default: true, efforts: ['high'] }];
    const { createRoot } = await import('react-dom/client');
    root = createRoot(host as unknown as HTMLElement);
    const errors: unknown[] = [];
    const render = () => {
        const snapshot = structuredClone(s.snapshot());
        root!.render(
            createElement(TaskPage, {
                t: snapshot.state.tasks[0],
                s: snapshot,
                now: Date.now(),
                open,
                leave: () => {},
                answer: () => {},
                initialDetail: id(0),
                act: async f => {
                    try {
                        await f();
                        render();
                    } catch (e) {
                        errors.push(e);
                    }
                },
            }),
        );
    };
    const click = async (button?: Host) => {
        expect(button?.tagName).toBe('BUTTON');
        expect(button?.attrs.disabled).toBeUndefined();
        await act(async () => Simulate.click(button as unknown as HTMLElement));
        expect(errors).toEqual([]);
    };
    const change = async (key: string, value: object) => {
        const input = host.id(key)!;
        Object.assign(input, value);
        await act(async () => Simulate.change(input as unknown as HTMLElement));
    };
    const old = structuredClone(board.assignments);
    expect(old.filter(done)).toHaveLength(11);
    await act(async () => render());
    await click(host.id('rework-open'));
    const panel = () => host.id('rework-panel')!;
    expect(panel().textContent).toContain(t('zh-TW', 'review.auto'));
    expect(panel().textContent).toContain('release.ok');
    expect(host.id('fix-PACK')?.attrs.disabled).toBeDefined();
    await click(panel().button('rework.talk'));
    const a = current(old[0])!;
    expect(open).toHaveBeenCalledWith(a.thread, a.turns[0]);
    await click(panel().button('tray.cancel'));
    expect(host.id('rework-panel')).toBeUndefined();
    expect(commands).toEqual([]);
    await click(host.id('rework-open'));
    await change('fix-B', { checked: true });
    await change('recheck-QA', { checked: true });
    await change('rework-reason', { value: 'Check the output' });
    const preview = host.id('rework-preview')!.textContent;
    for (const x of [a.id, a.turns[0], 'A-R2', 'B-R2', 'QA-Q2']) expect(preview).toContain(x);
    expect(preview).not.toContain('PACK-Q2');
    expect(commands).toEqual([]);
    expect(runs).toHaveLength(0);
    await click(host.id('rework-stage'));
    expect(host.id('rework-draft')?.textContent).toContain('Check the output');
    expect(board.assignments).toEqual(old);
    expect(board.roundDraft?.slice(12).map(x => x.dependsOn)).toEqual([[], ['A-R2'], ['B-R2', 'A-R2']]);
    s.tasks.advance(board);
    expect(runs).toHaveLength(0);
    const editor = () => host.find(n => n.attrs.class === 'assignment-editor')!;
    await click(host.find(n => n.attrs.class === 'assignment-toggle'));
    const editControl = async (control: Host, value: string) => {
        await act(async () =>
            Simulate.change(control as unknown as HTMLElement, {
                target: { value } as unknown as EventTarget,
            }),
        );
    };
    await editControl(
        editor().find(n => n.tagName === 'SELECT')!,
        other,
    );
    await editControl(
        editor()
            .find(n => n.attrs.class === 'draft-paths')!
            .find(n => n.tagName === 'TEXTAREA')!,
        'src/fixed.ts',
    );
    expect(runs).toHaveLength(0);
    await click(host.button('task.approveAndDispatch'));
    expect(board.assignments[12]).toMatchObject({ island: other, writeScope: ['src/fixed.ts'] });
    expect(commands.map(c => c.op)).toEqual(['autosave', 'autosave', 'confirmPlan']);
    expect(() => s.taskCommand(commands.at(-1)!)).toThrow();
    for (const [i, key] of ['A-R2', 'B-R2', 'QA-Q2'].entries()) {
        s.tasks.advance(board);
        expect(runs).toHaveLength(i + 1);
        expect(board.assignments.find(x => x.id === runs[i].thread.assignment)?.key).toBe(key);
        expect(runs[i].text).toContain('Check the output');
        await finish();
    }
    expect(runs).toHaveLength(3);
    expect(board.assignments.slice(0, 12)).toEqual(old);
    expect(board.reworkLinks?.map(x => x.source)).toEqual(old.slice(0, 3).map(a => a.id));
    expect(board.assignments.slice(12).every(a => done(a) && a.attempts.length === 1)).toBe(true);
});
