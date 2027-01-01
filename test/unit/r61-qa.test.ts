import { planBlocks } from '../../src/shared/task-plan-blocks';
import { TaskPlanCard, PlanContext } from '../../src/renderer/task-plan-card';
import { IssueBoard } from '../../src/renderer/task-issues';
import { InboxPage } from '../../src/renderer/inbox';
import { inboxNow, taskResult } from '../../src/shared/task-result';
import { act, createElement as h } from 'react';
import { Simulate } from 'react-dom/test-utils';
import { afterEach, test, expect, vi } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import { parse } from 'postcss';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { Codex } from '../../src/main/providers/codex';
import {
    current,
    fresh,
    done,
    allDone,
    type Input,
    type Command,
    type Assignment,
} from '../../src/shared/tasks';
import type { Environment } from '../../src/shared/task-preflight';
import { tr } from '../../src/shared/i18n';
import { TaskPage } from '../../src/renderer/task-page';
import { click, Host, mount, roots, stubHost } from '../fixtures/renderer-host';
import { tempDir } from '../fixtures/temp-dir';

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
const all = (node: Host, match: (n: Host) => boolean): Host[] => [
    ...(match(node) ? [node] : []),
    ...node.childNodes.flatMap(n => all(n, match)),
];
const cls = (name: string) => (n: Host) => n.attrs.class?.split(' ').includes(name) ?? false;
const element = (n: Host) => n as unknown as HTMLElement;
const change = async (n: Host, props: object) => {
    Object.assign(n, props);
    await act(async () => Simulate.change(element(n)));
};
const raw = (assignments: Input[]) =>
    '\x60\x60\x60json\n' + JSON.stringify({ assignments }) + '\n\x60\x60\x60';
const ready: Environment = { command: 'available', isolatedData: 'available' };

function fixture() {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const dir = tempDir(path.resolve('.cache/test/r61-qa-'));
    vi.stubEnv('COOPLAND_DATA', dir);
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
    const panel = s.authority.attachPanel();
    const send = vi.spyOn(Codex.prototype, 'send').mockImplementation(async r => {
        r.beforePrompt!();
        r.thread.remote ??= uuid();
        r.accepted?.();
    });
    const island = db.settings.islands.find(i => i.provider === 'codex')!.id;
    s.models[island] = [{ model: 'one', default: true, efforts: ['high'] }];
    const thread = s.thread(
        s.create(s.project(dir), island, { model: 'one', effort: 'high', permission: 'ask' }),
    );
    const task = s.tasks.command({
        op: 'fromThread',
        thread: thread.id,
        through: 0,
        title: 'Board',
        goal: 'Review',
    }) as string;
    const t = s.tasks.task(task);
    t.autoDispatch = t.reportToCoordinator = false;
    const rows: Input[] = Array.from({ length: 5 }, (_, i) => ({
        ...fresh(island, 'Q' + i),
        title: 'Case ' + i,
        brief: 'Check ' + i,
        requires: ['command', 'isolatedData', 'write'],
        model: 'one',
        writeScope: ['out/' + i],
    }));
    t.draft = { assignments: rows };
    const commands: Command[] = [],
        errors: unknown[] = [];
    const authority = vi.fn(async c => panel.command(frame, c));
    stubHost({
        refreshModels: async () => {},
        files: async () => [],
        worktree: { available: async () => false },
        taskAuthority: authority,
        task: async (c: Command) => {
            commands.push(c);
            return s.taskCommand(c);
        },
    });
    const prompt = vi.fn(() => false);
    Object.assign(window, { confirm: prompt, innerWidth: 340, innerHeight: 480 });
    const make = document.createElement.bind(document);
    Object.assign(document, {
        createElement: (tag: string) =>
            Object.assign(make(tag), {
                closest(this: Host, selector: string) {
                    for (let p: Host | null = this; p; p = p.parentNode)
                        if (
                            (selector === 'fieldset' && p.tagName === 'FIELDSET') ||
                            (selector.includes('.taskpage') && (cls('inline-plan')(p) || cls('taskpage')(p)))
                        )
                            return p;
                    return null;
                },
            }),
    });
    vi.spyOn(Host.prototype, 'querySelector').mockImplementation(function (this: Host, ...args: unknown[]) {
        if (args[0] === '.plan-permissions input')
            return this.find(cls('plan-permissions'))?.firstChild ?? null;
        if (args[0] === '.current-preflight > details')
            return this.find(cls('current-preflight'))?.firstChild ?? null;
        if (args[0] === '.preflight-block') return this.find(cls('preflight-block')) ?? null;
        if (args[0] === 'summary,button,input')
            return this.find(n => ['SUMMARY', 'BUTTON', 'INPUT'].includes(n.tagName)) ?? null;
        return null;
    } as Host['querySelector']);
    const snapshot = (env: Environment) => {
        const snap = structuredClone(s.snapshot());
        snap.environments = { [task]: env };
        return snap;
    };
    const ui = (env: Environment = ready) => {
        const snap = snapshot(env);
        return h(TaskPage, {
            initialEvidence: true,
            t: snap.state.tasks.find(x => x.id === task)!,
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
    const declare = async () => {
        for (const capability of ['command', 'isolatedData'] as const)
            await panel.command(frame, {
                action: 'environment',
                task,
                revision: t.planRevision ?? 0,
                capability,
                state: 'available',
                confirmed: true,
            });
    };
    return { s, task, t, thread, rows, ui, snapshot, authority, prompt, send, commands, errors, declare };
}
const primary = (host: Host) => host.find(cls('plan-commit'))!.find(cls('primary'))!;
const select = (host: Host) => all(host, n => n.tagName === 'SELECT');
const group = (host: Host, name: string) => all(host, n => n.attrs['data-need'] === name);

test.each([
    { kind: 'pass', blocked: 0, env: ready },
    { kind: 'unknown', blocked: 5, env: {} },
    { kind: 'one', blocked: 1, env: ready },
    { kind: 'mixed', blocked: 3, env: ready },
])(
    'five rows / $kind: one condition per state; counts are distinct rows, not facts',
    async ({ kind, blocked, env }) => {
        const { rows, ui, send, commands, prompt, authority } = fixture();
        if (kind === 'one' || kind === 'mixed') rows[2].permission = 'read';
        if (kind === 'mixed') {
            rows[3].dependsOn = ['Q2'];
            rows[4].deliverables = ['outside.md'];
        }
        const host = await mount(ui(env)),
            checks = host.id('task-preflight')!;
        expect(select(checks)).toHaveLength(2);
        expect(checks.textContent).not.toMatch(/git/i);
        expect(checks.firstChild!.textContent).toContain(tr('preflight.blocked') + ' ' + blocked);
        expect(primary(host).attrs.disabled !== undefined).toBe(blocked === 5);
        for (const need of ['command', 'isolatedData']) {
            const rows = group(checks, need);
            expect(rows).toHaveLength(1);
            expect(rows[0].firstChild!.textContent).toContain('5');
            for (let i = 0; i < 5; i++) expect(rows[0].textContent).toContain('Q' + i);
        }
        if (kind === 'one' || kind === 'mixed') expect(checks.textContent).toContain(tr('preflight.read'));
        if (kind === 'mixed') {
            expect(checks.textContent).toContain('outside.md');
            expect(checks.textContent).toContain(tr('preflight.dependency'));
        }
        if (blocked) {
            const blocker = checks.find(cls('preflight-block'))!;
            const focus = vi.spyOn(blocker, 'focus');
            await click(host.find(cls('plan-commit'))!.button('preflight.title'));
            expect(focus).toHaveBeenCalled();
        }
        const jump = checks.find(cls('environment-jump'));
        const focusControl = vi.spyOn(select(checks)[0], 'focus');
        await click(jump);
        expect(focusControl).toHaveBeenCalled();
        expect(prompt).not.toHaveBeenCalled();
        await change(select(checks)[0], { value: kind === 'unknown' ? 'available' : 'forbidden' });
        expect(prompt).toHaveBeenCalledOnce();
        expect(authority).not.toHaveBeenCalled();
        expect(commands).toEqual([]);
        expect(send).not.toHaveBeenCalled();
    },
);

test('only an actual Git requirement appears on the execution board; declaration is explicit and revision-bound', async () => {
    const { t, s, task, rows, ui, declare, authority, prompt, commands, send } = fixture();
    rows[1].requires!.push('git');
    await declare();
    s.tasks.command({ op: 'approve', task });
    const host = await mount(ui()),
        checks = host.id('task-preflight')!;
    const git = group(checks, 'git');
    expect(git).toHaveLength(1);
    expect(git[0].textContent).toContain('Q1');
    expect(git[0].textContent).not.toContain('Q2');
    expect(select(checks)).toHaveLength(3);
    prompt.mockReturnValueOnce(true);
    await change(
        checks.find(n => n.attrs['data-capability'] === 'git')!,
        { value: 'forbidden' },
    );
    expect(authority).toHaveBeenCalledWith({
        action: 'environment',
        capability: 'git',
        state: 'forbidden',
        task,
        revision: t.planRevision ?? 0,
        confirmed: true,
    });
    expect(commands).toEqual([]);
    expect(send).not.toHaveBeenCalled();
});

test('offer checks the retained manual restriction, not the optimistic suggestion; keep leaves the draft alone', async () => {
    const { t, rows, ui, send, commands, errors } = fixture();
    rows[0].permission = 'read';
    rows[0].brief = 'old ' + 'long'.repeat(800);
    t.draft!.raw = raw(rows.map(r => ({ ...r, brief: 'original' })));
    t.draftOffer = {
        turn: 'v2',
        raw: raw(rows.map(r => ({ ...r, permission: 'ask', requires: ['write'], brief: 'new ' + r.key }))),
    };
    const host = await mount(ui()),
        offer = host.id('draft-offer')!,
        checks = offer.id('task-preflight')!,
        diff = offer.id('plan-diff')!;
    expect(checks.textContent).toContain(tr('preflight.read'));
    expect(group(checks, 'isolatedData')).toHaveLength(1);
    expect(diff.textContent).toContain(tr('task.manualField'));
    expect(diff.textContent).toContain(tr('task.protectedField'));
    expect(diff.textContent).toContain(rows[0].brief);
    expect(diff.textContent).toContain('new Q0');
    expect(diff.find(cls('plan-change'))!.tagName).toBe('DETAILS');
    expect(offer.find(cls('offer-actions'))!.parentNode).toBe(offer);
    expect(primary(host).attrs.disabled).toBeDefined();
    await click(offer.button('task.keepDraft'));
    expect(commands.map(x => x.op)).toEqual(['keepDraft']);
    expect(errors).toEqual([]);
    expect(t.draft!.assignments[0].brief).toBe(rows[0].brief);
    expect(send).not.toHaveBeenCalled();
});

test('synthetic Tab order, focus, cancel, revision invalidation and double confirmation', async () => {
    const { t, rows, ui, commands, send, errors, declare } = fixture();
    rows[0].permission = 'full';
    await declare();
    const host = await mount(ui());
    const bar = () => host.find(cls('plan-commit'))!;
    const grant = () => host.find(cls('plan-permissions'))!.firstChild!;
    const focus = vi.spyOn(grant(), 'focus');
    await click(bar().find(cls('grant-jump')));
    expect(focus).toHaveBeenCalled();
    expect(primary(host).attrs.disabled).toBeDefined();
    await change(grant(), { checked: true });
    const buttons = all(bar(), n => n.tagName === 'BUTTON' && n.attrs.disabled === undefined);
    expect(buttons.at(-1)).toBe(primary(host));
    expect(buttons.every(n => !n.attrs.tabindex)).toBe(true);
    await act(async () => Simulate.keyDown(element(bar()), { key: 'Tab' }));
    await click(bar().button('tray.cancel'));
    expect(primary(host).attrs.disabled).toBeDefined();
    await change(grant(), { checked: true });
    t.planRevision = (t.planRevision ?? 0) + 1;
    await declare();
    await act(async () => roots[0].render(ui()));
    expect(primary(host).attrs.disabled).toBeDefined();
    expect(commands).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
    await change(grant(), { checked: true });
    await act(async () => {
        Simulate.click(element(primary(host)));
        Simulate.click(element(primary(host)));
    });
    expect(errors).toEqual([]);
    expect(commands.map(c => c.op)).toEqual(['confirmPlan']);
    expect(t.assignments).toHaveLength(5);
    expect(() => service!.taskCommand(commands[0])).toThrow();
    expect(send).not.toHaveBeenCalled();
});

test('long reviews scroll independently; wrapping and control order are CSS contracts, not a desktop test', () => {
    const css = parse(fs.readFileSync('src/renderer/tasks.css', 'utf8'));
    const declarations = (selector: string) => {
        const rules: string[] = [];
        css.walkRules(r => {
            if (r.selectors.includes(selector))
                r.walkDecls(d => {
                    rules.push(d.prop + ':' + d.value);
                });
        });
        return rules;
    };
    for (const selector of ['.plan-diff', '.preflight-body', '.offer-raw']) {
        const rules = declarations(selector);
        expect(rules).toContain('overflow:auto');
        expect(rules.some(r => r.startsWith('max-height:'))).toBe(true);
    }
    expect(declarations('.plan-commit .primary')).not.toContain('order:1');
    expect(declarations('.preflight-control select')).toContain('max-width:100%');
    expect(declarations('.plan-pair')).toContain('display:block');
});
async function ticket(reviewer: 'human' | 'worker') {
    const { s, task, t, rows, send } = fixture();
    for (const row of rows) row.requires = [];
    s.tasks.command({ op: 'approve', task });
    const [source, owner, check] = t.assignments;
    const finish = async (x: Assignment) => {
        s.active.get(s.tasks.launch(t, x, current(x) ? 'redispatch' : 'dispatch'))!.n.end('completed');
        for (let i = 0; i < 8; i++) await new Promise<void>(resolve => setImmediate(resolve));
        expect(done(x)).toBe(true);
        return current(x)!;
    };
    const a = await finish(source),
        b = await finish(owner);
    const base = { op: 'issue' as const, task, revision: t.planRevision ?? 0 };
    s.taskCommand({
        ...base,
        action: 'report',
        source: source.id,
        attempt: a.id,
        owner: owner.id,
        evidence: 'F01: empty then event',
    });
    const issue = () => t.issues![0];
    const step = () => ({ ...base, id: issue().id, sequence: issue().history.length });
    s.taskCommand({ ...step(), action: 'accept', owner: owner.id, attempt: b.id, evidence: 'Investigating' });
    const fix = {
        ...step(),
        action: 'fix' as const,
        owner: owner.id,
        version: 'v2',
        attempt: b.id,
        turn: b.turns.at(-1)!,
        evidence: 'Change submitted',
    };
    expect(() => s.taskCommand({ ...fix, reviewer: owner.id })).toThrow();
    const who = reviewer === 'human' ? 'human' : check.id;
    s.taskCommand({ ...fix, reviewer: who });
    expect(issue().state).toBe('verify');
    expect(allDone(t)).toBe(false);
    expect(send).toHaveBeenCalledTimes(2);
    const receipt = {
        ...step(),
        action: 'pass' as const,
        reviewer: who,
        version: 'v2',
        evidence: 'v2: empty then event, event retained',
        sameConditions: true,
    };
    const afterFix = issue().fix!.at + 10;
    vi.spyOn(Date, 'now').mockReturnValue(afterFix);
    return { s, issue, receipt, finish: () => finish(check), b, t, send };
}

test('only a human review with an independent result is actionable on both the board and the inbox', async () => {
    const { s, t, issue, receipt, finish, send } = await ticket('human');
    const decisions = () => {
        s.monitor.tasks();
        const snap = s.snapshot();
        return {
            snap,
            items: inboxNow(snap).filter(i => i.task === t.id && i.key.startsWith('issue:')),
            human: taskResult(t, snap).human,
        };
    };
    expect(decisions().items).toHaveLength(0);
    expect(decisions().human).toBeUndefined();
    const v = await finish();
    const { items, snap, human } = decisions();
    expect(human?.id).toBe(issue().id);
    expect(items).toHaveLength(1);
    const host = await mount(
        h(InboxPage, {
            s: snap,
            go: vi.fn(),
            act: async fn => void (await fn()),
            focus: '',
            now: Date.now(),
        }),
    );
    const card = host.find(n => n.attrs.id === 'issue-' + issue().id)!;
    expect(card.button('track.pass')?.attrs.disabled).toBeDefined();
    expect(card.button('track.fix')).toBeUndefined();
    expect(card.button('track.withdraw')).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(3);
    s.taskCommand({ ...receipt, attempt: v.id, turn: v.turns.at(-1) });
    expect(decisions().items).toHaveLength(0);
    expect(decisions().human).toBeUndefined();
    expect(s.monitor.box.items.find(i => i.id === items[0].id)?.state).not.toBe('open');
});

test('F01: manual sign-off cannot replace an independent fresh attempt', async () => {
    const { s, issue, receipt, b, finish } = await ticket('human');
    expect(() => s.taskCommand(receipt)).toThrow();
    expect(() => s.taskCommand({ ...receipt, attempt: b.id, turn: b.turns.at(-1) })).toThrow();
    const v = await finish();
    s.taskCommand({ ...receipt, attempt: v.id, turn: v.turns.at(-1) });
    expect(issue().state).toBe('closed');
});
test('F01: matching new attempt, conditions, evidence, version and current turn are all required', async () => {
    const { s, issue, receipt, finish, send } = await ticket('worker');
    const v = await finish();
    const pass = { ...receipt, attempt: v.id, turn: v.turns.at(-1) };
    for (const bad of [
        { version: 'v1' },
        { turn: 'stale' },
        { attempt: 'stale' },
        { evidence: ' ' },
        { sameConditions: false },
        { evidence: 'Change submitted' },
    ]) {
        expect(() => s.taskCommand({ ...pass, ...bad })).toThrow();
        expect(issue().state).toBe('verify');
    }
    s.taskCommand(pass);
    expect(issue().history.at(-1)).toMatchObject({
        attempt: v.id,
        turn: pass.turn,
        action: 'pass',
        version: 'v2',
        sameConditions: true,
    });
    expect(() => s.taskCommand(pass)).toThrow();
    expect(send).toHaveBeenCalledTimes(3);
});
test('proposal card and editor agree on retained limits. Adoption invalidates facts; review and cancel never sign', async () => {
    const { t, rows, ui, snapshot, thread, declare, commands, errors, send } = fixture();
    await declare();
    const before = structuredClone(rows);
    rows[2].permission = 'read';
    t.draft!.raw = raw(before);
    const proposal = raw(before.map(a => ({ ...a, brief: 'new ' + a.key, requires: ['write'] })));
    const base = { threadId: thread.id, turnId: 'offer', at: 1 };
    const [plan] = planBlocks([
        { ...base, seq: 1, kind: 'message.done', data: { id: 'msg', role: 'assistant', text: proposal } },
        { ...base, seq: 2, kind: 'turn.ended', data: { status: 'completed' } },
    ]);
    t.draftOffer = { turn: 'offer', source: plan.source, raw: proposal };
    const host = await mount(ui());
    const checks = host.id('draft-offer')!.id('task-preflight')!;
    expect(select(checks)).toHaveLength(0);
    expect(checks.textContent).toContain(tr('qa.recheck'));
    expect(checks.textContent).toContain(tr('preflight.unknown'));
    const adopt = vi.fn(async () => {});
    const card = await mount(
        h(
            PlanContext.Provider,
            { value: { s: snapshot(ready), task: t, thread, adopt, open: () => {} } },
            h(TaskPlanCard, { plan }),
        ),
    );
    expect(group(card, 'command')).toHaveLength(1);
    expect(card.textContent).toContain(tr('preflight.read'));
    expect(card.textContent).toContain(tr('preflight.unknown'));
    expect(card.id('plan-diff')!.textContent).toContain(tr('task.protectedField'));
    expect(adopt).not.toHaveBeenCalled();
    await click(host.button('task.replaceDraft'));
    expect(errors).toEqual([]);
    expect(t.draft!.assignments[2]).toMatchObject({
        permission: 'read',
        requires: rows[2].requires,
        brief: 'new Q2',
    });
    expect(service!.snapshot().environments?.[t.id]?.command).toBeUndefined();
    await act(async () => roots[0].render(ui({})));
    const actual = host.id('plan-diff')!;
    expect(actual.textContent).toContain(tr('qa.before'));
    expect(actual.textContent).toContain('new Q2');
    expect(actual.textContent).not.toContain(tr('task.protectedField'));
    expect(primary(host).attrs.disabled).toBeDefined();
    await declare();
    await act(async () => roots[0].render(ui()));
    expect(primary(host).attrs.disabled).toBeDefined();
    const review = () => host.find(cls('plan-revision'))!.firstChild!;
    await change(review(), { checked: true });
    expect(primary(host).attrs.disabled).toBeUndefined();
    await click(host.find(cls('plan-commit'))!.button('tray.cancel'));
    expect(primary(host).attrs.disabled).toBeDefined();
    expect(commands.map(c => c.op)).toEqual(['replaceDraft']);
    expect(send).not.toHaveBeenCalled();
});

test('F01 board: no default verdict, attempt choice or evidence; manual signature needs a matching record', async () => {
    const { s, t, finish, send, issue } = await ticket('human');
    const run = vi.fn((c: Command) => {
        s.taskCommand(c);
    });
    const view = () => h(IssueBoard, { t: structuredClone(t), run });
    const host = await mount(view());
    const article = () => host.find(n => n.tagName === 'ARTICLE')!;
    const pass = () => article().button('track.pass')!;
    expect(pass().attrs.disabled).toBeDefined();
    const v = await finish();
    await act(async () => roots[0].render(view()));
    expect(pass().attrs.disabled).toBeDefined();
    await change(select(article())[0], { value: v.id });
    const note = article().find(n => n.tagName === 'TEXTAREA')!;
    const box = article().find(n => n.attrs.type === 'checkbox')!;
    await change(note, { value: 'Change submitted' });
    await change(box, { checked: true });
    expect(pass().attrs.disabled).toBeDefined();
    await change(box, { checked: false });
    await change(note, { value: 'v2: measured the original empty-event case again' });
    expect(pass().attrs.disabled).toBeDefined();
    expect(run).not.toHaveBeenCalled();
    await change(box, { checked: true });
    expect(pass().attrs.disabled).toBeUndefined();
    await click(pass());
    expect(issue().state).toBe('closed');
    expect(run).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledTimes(3);
});
