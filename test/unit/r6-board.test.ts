import { act, createElement as h } from 'react';
import { Simulate } from 'react-dom/test-utils';
import { afterEach, test, expect, vi } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import { parse } from 'postcss';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { Codex } from '../../src/main/providers/codex';
import type { Run } from '../../src/main/providers/types';
import { fresh, type Command } from '../../src/shared/tasks';
import { planInput, type PatchState } from '../../src/shared/task-plan-blocks';
import { tr } from '../../src/shared/i18n';
import { TaskPage } from '../../src/renderer/task-page';
import { PatchReview, PlanDiff } from '../../src/renderer/task-plan-diff';
import type { Snapshot } from '../../src/shared/types';
import { click, Host, mount, roots, stubHost } from '../fixtures/renderer-host';
import { tempDir } from '../fixtures/temp-dir';
import { sample } from './150-final-sample';
import type { PanelCommand } from '../../src/shared/tasks';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let service: Service | undefined;
afterEach(async () => {
    await act(async () => {
        for (const root of roots.splice(0)) root.unmount();
    });
    service?.close();
    service = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});
function all(node: Host, match: (n: Host) => boolean): Host[] {
    return [...(match(node) ? [node] : []), ...node.childNodes.flatMap(n => all(n, match))];
}
const byClass = (cls: string) => (n: Host) => n.attrs.class?.split(' ').includes(cls) ?? false;
const control = (node: Host) => node as unknown as HTMLElement;
const change = async (node: Host, props: object) => {
    Object.assign(node, props);
    await act(async () => Simulate.change(control(node)));
};

test('wide and narrow CSS use only the dedicated pair, not the surrounding label or a column flex basis', () => {
    const css = parse(fs.readFileSync('src/renderer/tasks.css', 'utf8'));
    const pair: string[] = [],
        basis: string[] = [],
        paths: string[] = [];
    css.walkRules(rule => {
        expect(rule.selector).not.toContain(':has(> del + ins)');
        rule.walkDecls(d => {
            if (rule.selector === '.plan-pair') pair.push(d.prop + ':' + d.value);
            if (rule.selectors.includes('.plan-diff') && d.prop.startsWith('flex')) basis.push(d.value);
            if (rule.selectors.includes('.plan-item')) paths.push(d.prop + ':' + d.value);
        });
    });
    expect(basis).not.toContain('100%');
    expect(pair).toEqual(
        expect.arrayContaining([
            'display:grid',
            'grid-template-columns:minmax(0, 1fr) auto minmax(0, 1fr)',
            'display:block',
        ]),
    );
    expect(paths).toEqual(expect.arrayContaining(['display:block', 'overflow-wrap:anywhere']));
});

test('patch and proposal keep labels outside the old/arrow/new triplet, one-sided dependencies and six paths', async () => {
    stubHost({});
    const s = { settings: { islands: [], language: 'zh-TW' } } as unknown as Snapshot;
    const before = {
        ...fresh('fake'),
        title: 'Old title',
        brief: '## Section\n' + 'abcdef'.repeat(300) + 'OLD suffix',
        dependsOn: ['B'],
    };
    const after = {
        ...before,
        title: 'New title',
        brief: before.brief.replace('OLD', 'NEW'),
        dependsOn: [],
        deliverables: Array.from({ length: 6 }, (_, i) => 'docs/' + 'long-'.repeat(35) + i + '.md'),
    };
    const patch: PatchState = {
        edited: false,
        pins: {},
        userEdited: [],
        reviews: [
            {
                at: 1,
                revision: 50,
                briefs: { A: { before: before.brief, after: after.brief } },
                diff: {
                    changed: [
                        {
                            key: 'A',
                            row: 'A',
                            before,
                            after,
                            fields: ['title', 'deliverables', 'dependsOn', 'brief'],
                            dependsOn: { added: [], removed: ['B'] },
                        },
                    ],
                    permission: [],
                    added: [],
                    removed: [],
                    downstream: [],
                    unchanged: 0,
                    userEdited: [],
                },
            },
        ],
    };
    for (const view of [
        h(PatchReview, { patch, s }),
        h(PlanDiff, { s, current: [before], incoming: [after] }),
    ]) {
        const host = await mount(view);
        const card = host.find(byClass('plan-change'))!;
        const pairs = all(card, byClass('plan-pair'));
        expect(pairs).toHaveLength(3);
        for (const pair of pairs) {
            expect(pair.childNodes.map(x => x.tagName)).toEqual(['DEL', 'SPAN', 'INS']);
            expect(pair.parentNode!.firstChild!.attrs.class).toBe('plan-label');
        }
        expect(pairs[0].textContent).toBe('Old title→New title');
        expect(pairs[2].textContent).toBe('B→—');
        expect(all(pairs[1], byClass('plan-item')).map(n => n.textContent)).toEqual(after.deliverables);
    }
});

async function fixture(oldCount: number, newCount: number, replay = false) {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const dir = tempDir(path.resolve('.cache/test/r6-board-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    const runs: Run[] = [],
        commands: Command[] = [],
        errors: unknown[] = [];
    vi.spyOn(Codex.prototype, 'send').mockImplementation(async r => {
        r.beforePrompt!();
        r.thread.remote ??= uuid();
        r.accepted?.();
        if (!runs.length) {
            fs.mkdirSync(path.join(dir, 'out'), { recursive: true });
            const file = path.join(dir, 'out/a.txt');
            fs.writeFileSync(file, 'synthetic output');
            // The synchronous fake can finish within a single filesystem tick.
            // Simulate a later output, keeping the real freshness check in place.
            const written = new Date(Date.now() + 1000);
            fs.utimesSync(file, written, written);
            expect(fs.statSync(file).mtimeMs).toBeGreaterThanOrEqual(written.getTime() - 1);
        }
        if (replay) {
            const row = board.assignments.find(a => a.id === r.thread.assignment)!;
            const file = path.join(dir, row.deliverables[0]);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, 'proof-' + row.key);
            const at = new Date(Date.now() + 1000);
            fs.utimesSync(file, at, at);
        }
        runs.push(r);
    });
    const db = new Store(dir);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    const frame = {};
    const s = (service = new Service(
        db,
        () => {},
        undefined,
        undefined,
        () => frame,
    ));
    const authority = replay ? s.authority.attachPanel() : undefined;
    const history = replay ? sample('plan').state.tasks[0] : undefined;
    const island = db.settings.islands.find(i => i.provider === 'codex')!.id;
    s.models[island] = [{ model: 'alpha', default: true, efforts: ['high'] }];
    const project = s.project(dir);
    const thread = s.create(project, island, { model: 'alpha', effort: 'high', permission: 'ask' });
    const task = s.tasks.command({
        op: 'fromThread',
        thread,
        through: 0,
        title: 'Board',
        goal: 'Review',
    }) as string;
    const board = s.tasks.task(task);
    board.autoDispatch = board.reportToCoordinator = false;
    const row = (key: string) => ({
        ...fresh(island, key),
        model: 'alpha',
        title: 'Work ' + key,
        brief: 'Inspect ' + key,
    });
    board.draft = {
        assignments: history
            ? history.assignments.map(a => ({ ...planInput(a), island, model: 'alpha' }))
            : Array.from({ length: oldCount }, (_, i) => ({
                  ...row('H' + i),
                  dependsOn: i === 2 ? ['H1'] : [],
                  writeScope: i === 0 ? ['out'] : [],
                  deliverables: i === 0 ? ['out/a.txt'] : [],
              })),
    };
    s.tasks.command({ op: 'approve', task });
    board.assignments.forEach((a, i) => {
        a.round = history
            ? history.assignments[i].round
            : i === 0
              ? undefined
              : 1 + Math.floor((i * 7) / oldCount);
        if (history && !history.assignments[i].attempts.length) return;
        a.attempts.push({
            id: uuid(),
            n: 1,
            thread: '',
            turns: [uuid()],
            kind: 'dispatch',
            startedAt: 1,
            endedAt: 2,
            status: history?.assignments[i].attempts[0].status ?? 'completed',
        });
    });
    board.reviewReceipts = { H2: 'prior' };
    const receipt = structuredClone(board.reviewReceipts);
    const old = structuredClone(board.assignments);
    const rows = history
        ? history.roundDraft!.slice(oldCount).map(row => ({
              ...row,
              island,
              model: 'alpha',
              permission: 'full' as const,
          }))
        : Array.from({ length: newCount }, (_, i) => ({
              ...row('N' + i),
              brief: 'Review '.repeat(320) + 'final-' + i,
              permission: 'full' as const,
              dependsOn: i ? ['N0'] : ['H1'],
              writeScope: i ? [] : ['out'],
              deliverables: i ? [] : ['out/a.txt'],
          }));
    board.roundDraft = [...board.assignments.map(planInput), ...rows];
    board.autoDispatch = true;
    let failSave = false;
    stubHost({
        ...(authority && { taskAuthority: (cmd: PanelCommand) => authority.command(frame, cmd) }),
        roundProducts: async (id: string) => s.tasks.roundProducts(id),
        refreshModels: async () => {},
        files: async () => [true],
        worktree: { available: async () => false },
        task: async (c: Command) => {
            commands.push(c);
            if (failSave && c.op === 'autosave') throw Error('synthetic save failure');
            return s.taskCommand(c);
        },
    });
    // Only the ancestry query for editor focus and permission navigation is needed here.
    const make = document.createElement.bind(document);
    Object.assign(document, {
        createElement: (tag: string) =>
            Object.assign(make(tag), {
                closest(this: Host, selector: string) {
                    let n: Host | null = this;
                    while (n) {
                        if (
                            (selector === 'fieldset' && n.tagName === 'FIELDSET') ||
                            (selector.includes('.taskpage') && byClass('taskpage')(n))
                        )
                            return n;
                        n = n.parentNode;
                    }
                    return null;
                },
            }),
    });
    vi.spyOn(Host.prototype, 'querySelector').mockImplementation(function (this: Host, ...args: unknown[]) {
        if (args[0] === '.plan-permissions input')
            return this.find(byClass('plan-permissions'))?.firstChild ?? null;
        return null;
    } as Host['querySelector']);
    const ui = (mode?: 'reply' | 'report' | 'stale-log') => {
        const snap = structuredClone(s.snapshot());
        const t = snap.state.tasks.find(a => a.id === task)!;
        if (mode) {
            snap.busyThreads = mode === 'stale-log' ? [] : [thread];
            snap.logs[thread] = [
                { kind: 'turn.started', turnId: 'live', seq: 1, threadId: thread, at: 1, data: {} },
            ];
            t.reportTurn = mode === 'report' ? 'live' : 'prior';
        }
        return h(TaskPage, {
            t,
            s: snap,
            now: Date.now(),
            open: () => {},
            leave: () => {},
            answer: () => {},
            act: async f => {
                try {
                    await f();
                } catch (e) {
                    errors.push(e);
                }
            },
        });
    };
    const host = await mount(ui());
    const render = async (mode?: Parameters<typeof ui>[0]) => act(async () => roots[0].render(ui(mode)));
    const primary = () => host.find(byClass('plan-commit'))!.find(byClass('primary'))!;
    const consent = () => host.find(byClass('plan-permissions'))!.firstChild!;
    const edit = async () => {
        await click(host.find(byClass('assignment-toggle')));
        const title = all(host.find(byClass('draft-identity'))!, n => n.tagName === 'INPUT')[1];
        await change(title, { value: 'Edited by hand' });
    };
    return {
        s,
        host,
        board,
        old,
        receipt,
        runs,
        rows,
        commands,
        errors,
        render,
        primary,
        consent,
        edit,
        setFailure: (v: boolean) => {
            failSave = v;
        },
    };
}

test.each([
    [41, 4],
    [45, 7],
])(
    'fold %i history rows after checks and consent; approval stays outside the scroll area for %i new rows',
    async (n, m) => {
        const { host, board, primary, consent, commands, render, errors, old, receipt, rows, s, runs, edit } =
            await fixture(n, m);
        const nodes = all(host, () => true);
        const history = () => host.find(byClass('draft-history'))!;
        expect(all(host, byClass('assignment-toggle'))).toHaveLength(m);
        expect(history().tagName).toBe('DETAILS');
        expect(history().attrs.open).toBeUndefined();
        expect(primary().parentNode?.parentNode).toBe(host.find(byClass('taskpage')));
        for (const el of [host.id('task-preflight'), consent()]) {
            expect(nodes.indexOf(el!)).toBeGreaterThan(-1);
            expect(nodes.indexOf(el!)).toBeLessThan(nodes.indexOf(history()));
        }
        expect(primary().attrs.disabled).toBeDefined();
        await click(primary());
        expect(host.textContent).toContain(tr('r6Board.grant'));
        const focus = vi.spyOn(consent(), 'focus');
        await click(host.find(byClass('grant-jump')));
        expect(focus).toHaveBeenCalled();
        expect(commands).toHaveLength(0);
        await edit();
        expect(all(history(), byClass('draft-started'))).toHaveLength(n);
        expect(commands).toHaveLength(0);
        expect(host.textContent).toContain('Edited by hand');
        await act(async () => Simulate.blur(control(host.find(byClass('taskpage'))!)));
        await render();
        expect(board.roundDraft![n].title).toBe('Edited by hand');
        expect(errors).toEqual([]);
        board.assignments[0].attempts[0].status = 'running';
        board.assignments[1].attempts[0].status = 'missing';
        await render();
        expect(host.id('task-preflight')!.textContent).toContain(tr('preflight.collision'));

        await change(consent(), { checked: true });
        expect(primary().attrs.disabled).toBeDefined();
        expect(host.find(byClass('plan-reason'))?.textContent).toBe(tr('preflight.blocked'));
        board.assignments[0].attempts[0].status = 'completed';
        board.assignments[1].attempts[0].status = 'completed';
        await render('reply');
        expect(host.find(byClass('plan-reason'))?.textContent).toBe(tr('r6Board.reply'));
        expect(host.textContent).not.toContain(tr('board.summarizing'));
        await render('report');
        expect(host.find(byClass('plan-reason'))?.textContent).toBe(tr('board.summarizing'));
        await render('stale-log');
        expect(primary().attrs.disabled).toBeUndefined();
        board.planRevision = (board.planRevision ?? 0) + 1;
        await render();
        expect(primary().attrs.disabled).toBeDefined();
        await click(primary());
        expect(commands.map(c => c.op)).toEqual(['autosave']);
        expect(runs).toHaveLength(0);
        await change(consent(), { checked: true });
        expect(primary().attrs.disabled).toBeUndefined();
        await act(async () => {
            Simulate.click(control(primary()));
            Simulate.click(control(primary()));
        });
        expect(errors).toEqual([]);
        expect(commands.map(c => c.op)).toEqual(['autosave', 'confirmPlan']);
        expect(board.assignments.slice(0, n)).toEqual(old);
        expect(board.reviewReceipts).toEqual(receipt);
        expect(board.assignments.slice(n).map(a => a.key)).toEqual(rows.map(a => a.key));
        expect(board.assignments[n].round).toBe(8);
        expect(board.assignments[n].title).toBe('Edited by hand');
        expect(board.assignments.slice(n).map(a => a.permission)).toEqual(rows.map(() => 'full'));
        expect(board.assignments.slice(n).map(a => a.brief)).toEqual(rows.map(r => r.brief));
        const stale = commands.at(-1)!;
        expect(() => s.taskCommand(stale)).toThrow();
        for (let i = 0; i < m; i++) {
            s.tasks.advance(board);
            expect(runs.length, JSON.stringify(board.assignments[n].attempts.at(-1)?.status)).toBeGreaterThan(
                i,
            );
            runs[i].n.end('completed');
            await new Promise<void>(resolve => setImmediate(resolve));
        }
        expect(runs.map(r => r.thread.assignment).sort()).toEqual(
            board.assignments
                .slice(n)
                .map(a => a.id)
                .sort(),
        );
        expect(board.assignments.slice(0, n)).toEqual(old);
        expect(board.reviewReceipts).toEqual(receipt);
    },
);

test.each(['discard', 'approve'])(
    '59 rows over ten rounds and five new jobs: %s acts on this round only',
    async mode => {
        const { host, board, old, runs, commands, s, render, primary, consent, edit, errors } = await fixture(
            59,
            5,
            true,
        );
        const controls = () => all(host, n => !!n.attrs['data-capability']);
        const panel = () => host.find(byClass('plan-commit'))!;
        const check = vi.fn(() => false);
        Object.assign(window, { confirm: check });
        expect(old[0].key).toBe('M');
        expect(old[9].attempts[0].status).toBe('stopped');
        expect(old[56].attempts).toHaveLength(0);
        expect(old[56].dependsOn).toEqual(['W9']);
        expect(old.at(-1)?.round).toBe(10);
        expect(all(host, byClass('assignment-toggle'))).toHaveLength(5);
        expect(controls()).toHaveLength(2);
        expect(host.id('task-preflight')?.textContent).toContain(tr('delivery.conditions', { n: 2 }));
        expect(host.id('task-preflight')?.textContent).not.toContain('W9');
        expect(host.id('task-preflight')?.textContent).not.toContain('W56');
        expect(host.id('task-preflight')?.textContent).not.toContain('R7-JOIN');
        expect(primary().attrs.disabled).toBeDefined();
        await change(controls()[0], { value: 'available' });
        expect(check).toHaveBeenCalledOnce();
        expect(commands).toHaveLength(0);
        expect(runs).toHaveLength(0);
        if (mode === 'discard') {
            await click(panel().button('task.discardRound'));
            await render();
            expect(commands.map(c => c.op)).toEqual(['cancelRound']);
            expect(board.roundDraft).toBeUndefined();
            expect(board.assignments).toEqual(old);
            expect(runs).toHaveLength(0);
            expect(errors).toEqual([]);
            return;
        }
        await edit();
        await act(async () => Simulate.blur(control(host.find(byClass('taskpage'))!)));
        await render();
        await click(panel().find(n => n.attrs['aria-label'] === tr('chat.backToTaskBoard')));
        expect(runs).toHaveLength(0);
        expect(board.roundDraft![59].title).toBe('Edited by hand');
        await click(host.id('show-result'));
        expect(host.textContent).toContain('Edited by hand');
        check.mockReturnValue(true);
        for (const cap of ['command', 'isolatedData']) {
            await change(
                controls().find(n => n.attrs['data-capability'] === cap)!,
                { value: 'available' },
            );
            await render();
            expect(primary().attrs.disabled).toBeDefined();
            expect(runs).toHaveLength(0);
        }
        expect(check).toHaveBeenCalledTimes(3);
        await change(consent(), { checked: true });
        expect(primary().attrs.disabled).toBeUndefined();
        await act(async () => {
            Simulate.click(control(primary()));
            Simulate.click(control(primary()));
        });
        expect(errors).toEqual([]);
        expect(commands.map(c => c.op)).toEqual(['autosave', 'confirmPlan']);
        const confirm = commands.at(-1)!;
        expect(confirm).toMatchObject({ op: 'confirmPlan', full: ['T0', 'T1', 'T2', 'T3', 'T4'] });
        expect(() => s.taskCommand(confirm)).toThrow();
        expect(board.assignments[59].title).toBe('Edited by hand');
        expect(board.assignments.slice(59).map(a => a.round)).toEqual([11, 11, 11, 11, 11]);
        for (let i = 0; i < 5; i++) {
            s.tasks.advance(board);
            expect(runs.length).toBeGreaterThan(i);
            runs[i].n.end('completed');
            await new Promise<void>(resolve => setImmediate(resolve));
        }
        expect(runs.map(r => r.thread.assignment).sort()).toEqual(
            board.assignments
                .slice(59)
                .map(a => a.id)
                .sort(),
        );
        expect(board.assignments.slice(0, 59)).toEqual(old);
        await render();
        expect(host.id('round-delivery')?.textContent).toContain(
            tr('board.roundProgress', { done: 5, total: 5 }),
        );
        expect(host.textContent).not.toContain('make-pre.cjs');
        expect(s.tasks.roundProducts(board.id).items.map(p => p.path)).toEqual(['current/4/result']);
    },
);

test('failed save keeps edits and blocks confirmation, a newer proposal remains a separate decision', async () => {
    const { host, board, render, edit, setFailure, primary, commands } = await fixture(3, 2);
    board.draftOffer = { turn: 'newer', raw: '{}' };
    await render();
    expect(host.find(byClass('plan-reason'))?.textContent).toBe(tr('task.reviewDraft'));
    delete board.draftOffer;
    await render();
    setFailure(true);
    await edit();
    expect(host.find(byClass('plan-reason'))?.textContent).toBe(tr('task.saving'));
    await act(async () => Simulate.blur(control(host.find(byClass('taskpage'))!)));
    expect(primary().attrs.disabled).toBeDefined();
    expect(host.textContent).toContain('synthetic save failure');
    expect(host.textContent).toContain('Edited by hand');
    expect(commands.map(c => c.op)).toEqual(['autosave']);
});
