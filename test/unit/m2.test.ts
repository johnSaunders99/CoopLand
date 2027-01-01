import { taskCatalog } from '../fixtures/effort-catalog';
import { say } from '../../src/shared/i18n';
import { tempDir } from '../fixtures/temp-dir';
import { test, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { inspectFile } from '../../src/main/task-engine';
import {
    cleanPath,
    current,
    parsePlan,
    status,
    validate,
    warnings,
    fresh,
    signature,
    type Input,
    type Task,
    type Assignment,
} from '../../src/shared/tasks';
import { ledger, overview, combine } from '../../src/renderer/ledger';
import { Normalizer } from '../../src/main/providers/normalize';
import { view } from '../../src/renderer/view';
import type { Event } from '../../src/shared/types';
vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const scratch = () => tempDir(path.resolve('.cache/test/m2-'));
afterEach(() => {
    vi.unstubAllEnvs();
});
function setup(checkpoints = false) {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const dir = scratch(),
        cwd = path.join(dir, 'project');
    fs.mkdirSync(cwd);
    vi.stubEnv('COOPLAND_DATA', dir);
    const db = new Store(dir);
    db.settings.checkpoints.enabled = checkpoints;
    db.configure(db.settings);
    const s = new Service(db, () => {}),
        project = s.project(cwd),
        island = db.settings.islands[0].id;
    taskCatalog(s);
    const key = s.tasks.command({
        op: 'create',
        title: '整合',
        goal: '驗證',
        project,
        island: db.settings.islands[1].id,
    }) as string;
    const t = s.tasks.task(key),
        input = (key: string, brief = '[[fake:plain]]'): Input => ({
            ...fresh(island, key),
            title: key,
            brief,
        });
    const approve = (xs: Input[]) => {
        s.tasks.command({ op: 'draft', task: t.id, assignments: xs });
        s.tasks.command({ op: 'approve', task: t.id });
    };
    return { s, t, dir, input, approve, db };
}
async function until(p: () => unknown) {
    const start = Date.now();
    while (!p()) {
        // A dispatch chain now includes serialized before/after snapshots on real Git for Windows.
        if (Date.now() - start > 30000) throw Error('逾時：' + p);
        await new Promise(r => setTimeout(r, 15));
    }
}
test('路徑與間接依賴、解析最後一段草案', () => {
    const a = { ...fresh('i'), title: '甲', brief: '工作', writeScope: ['DOCS/'] },
        b = { ...a, key: 'B', writeScope: ['docs/a.md'] },
        c = { ...a, key: 'C', dependsOn: ['B'] };
    expect(warnings([a, b, c], a)).toHaveLength(2);
    b.dependsOn = ['A'];
    expect(warnings([a, b, c], a)).toEqual([]);
    expect(warnings([a, { ...b, dependsOn: [], writeScope: ['docs2/a'] }], a)).toEqual([]);
    for (const p of ['../out', 'C:/out', '/out', 'a/*', 'a/../../b']) expect(() => cleanPath(p)).toThrow();
    expect(cleanPath('a\\b/../c')).toBe('a/c');
    const islands = [{ id: 'i', provider: 'codex' as const }];
    const catalog = { i: [{ model: 'fixture', default: true, efforts: ['high'] }] };
    const raw = (x: Input[]) => '```json\n' + JSON.stringify({ assignments: x }) + '\n```';
    expect(parsePlan(raw([]) + raw([a, b, c]), islands, [], undefined, catalog).problems).toEqual([]);
    expect(parsePlan('沒有', islands, [], undefined, catalog).problems.length).toBe(1);
    expect(parsePlan('```json { ```', islands, [], undefined, catalog).problems.length).toBe(1);
    expect(
        parsePlan(raw([a]), [])
            .problems.map(m => say('zh-TW', m))
            .join(),
    ).toContain('島');
    a.dependsOn = ['C'];
    expect(
        parsePlan(raw([a, b, c]), islands, [], undefined, catalog)
            .problems.map(m => say('zh-TW', m))
            .join(),
    ).toContain('循環');
    expect(
        validate([a], islands, [], undefined, catalog)
            .map(m => say('zh-TW', m))
            .join(),
    ).toContain('找不到前項');
});
test('狀態、交付時間與檔案類型', () => {
    const { s, t, input, dir } = setup();
    const a: Assignment = { ...input('A'), id: 'a', task: t.id, attempts: [] };
    t.assignments.push(a);
    expect(status(t, a)).toBe('draft');
    t.phase = 'active';
    expect(status(t, a)).toBe('ready');
    a.attempts.push({
        id: 'r',
        thread: 't',
        n: 1,
        kind: 'dispatch',
        startedAt: 100,
        turns: [],
        status: 'running',
    });
    expect(status(t, a)).toBe('running');
    const b = { ...a, key: 'B', attempts: [], dependsOn: ['A'] };
    t.assignments.push(b);
    expect(status(t, b)).toBe('blocked');
    b.dependsOn = [];
    t.maxParallel = 1;
    expect(status(t, b)).toBe('queued');
    for (const [key, label] of Object.entries({
        completed: 'done',
        failed: 'failed',
        missing: 'missing',
        stopped: 'stopped',
    })) {
        a.attempts[0].status = key as any;
        expect(status(t, a)).toBe(label);
    }
    a.attempts[0].status = 'completed';
    a.gate = 'review';
    expect(status(t, a)).toBe('review');
    a.doneBy = 'user';
    expect(status(t, a)).toBe('done');
    expect(inspectFile(dir, 'report')).toBe(false);
    fs.writeFileSync(path.join(dir, 'report'), 'ok');
    expect(inspectFile(dir, 'report', Date.now() + 10000)).toBe(false);
    expect(inspectFile(dir, 'report', Date.now() - 10000)).toBe(true);
    expect(inspectFile(dir, 'threads')).toBe(false);
    s.close();
});
test('假協調者、批准、並行、前項交接、彙整只送一次與對帳', async () => {
    const { s, t, db, dir, approve } = setup(true);
    try {
        t.goal = '[[fake:plan]] 規劃';
        s.tasks.command({ op: 'plan', task: t.id });
        await until(() => !t.coordinator?.planning);
        expect(t.draft?.problems).toEqual([]);
        expect(t.draft?.assignments.length).toBe(3);
        approve(t.draft!.assignments);
        const [a, b, c] = t.assignments;
        expect([a, b, c].map(x => status(t, x))).toEqual(['running', 'running', 'blocked']);
        const th = current(a)!.thread;
        await until(() => s.active.get(th)?.approvals.size);
        s.decide(th, [...s.active.get(th)!.approvals.keys()][0], 'allow');
        await until(() => t.reportedSignature && !s.active.size);
        expect(t.assignments.map(x => status(t, x))).toEqual(['done', 'done', 'done']);
        expect(s.tasks.files(t.id, c.id)).toEqual([true]);
        expect(db.logs[current(c)!.thread].find(e => e.kind === 'message.done')?.data.text).toContain(
            'docs/A.md（存在）',
        );
        const sig = signature(t),
            co = t.coordinator!.thread!,
            len = db.logs[co].length;
        s.tasks.command({ op: 'report', task: t.id });
        expect(db.logs[co]).toHaveLength(len);
        // The stored value covers these statuses plus the deliverables' times.
        expect(t.reportedSignature?.startsWith(sig + '\n')).toBe(true);
        const rows = overview(t, s.snapshot());
        expect(rows.map(r => r.name)).toContain('協調者');
        const expected = Object.values(db.logs).map(ev => view(ev).total);
        for (const [k, v] of Object.entries(combine(expected)))
            expect(rows.at(-1)!.counts[k as keyof (typeof expected)[0]] ?? 0).toBe(v);
        const restored = new Store(dir);
        expect(restored.state.tasks[0]).toEqual(t);
        expect(overview(t, { ...s.snapshot(), logs: restored.logs })).toEqual(rows);
    } finally {
        s.close();
    }
}, 90000);
test('上限、失敗不重派、同島並行、晚到的舊串與同串續做', async () => {
    const { s, t, input, approve } = setup();
    try {
        t.maxParallel = 2;
        approve([
            input('A', '[[fake:slow]]'),
            input('B', '[[fake:slow]]'),
            { ...input('C', '[[fake:plain]]'), deliverables: ['none'] },
        ]);
        const [a, b, c] = t.assignments;
        expect(status(t, c)).toBe('queued');
        expect(current(a)!.thread).not.toBe(current(b)!.thread);
        await until(() => status(t, c) === 'missing' && !s.active.size);
        expect([status(t, a), status(t, b)]).toEqual(['done', 'done']);
        const first = current(c)!;
        s.tasks.command({ op: 'action', task: t.id, assignment: c.id, action: 'redispatch' });
        const second = current(c)!;
        s.tasks.event(s.thread(first.thread), first.turns[0], 'turn.ended', { status: 'failed' });
        expect(second.status).toBe('running');
        await until(() => second.status === 'missing');
        s.tasks.command({
            op: 'action',
            task: t.id,
            assignment: c.id,
            action: 'continue',
            message: '[[fake:slow deliver:none]]',
        });
        expect(second.status).toBe('superseded');
        expect(current(c)!.thread).toBe(second.thread);
        await until(() => status(t, c) === 'done');
        expect(current(c)!.turns).toHaveLength(1);
        const assignmentThreads = [...new Set(c.attempts.map(r => r.thread))];
        expect(assignmentThreads).toHaveLength(2);
        expect(assignmentThreads.flatMap(th => [...ledger(s.db.logs[th]).turns.keys()])).toHaveLength(3);
        const expected = combine(Object.values(s.db.logs).map(ev => view(ev).total));
        expect(overview(t, s.snapshot()).at(-1)!.counts.output).toBe(expected.output);
    } finally {
        s.close();
    }
}, 90000);
test('重開只停止未結束的嘗試，不自動派工', async () => {
    const { s, t, dir, input, approve } = setup();
    t.maxParallel = 1;
    try {
        approve([input('A', '[[fake:silent]]'), input('B')]);
        await until(() => s.thread(current(t.assignments[0])!.thread).remote);
        s.close();
        const next = new Service(new Store(dir), () => {});
        const task = next.tasks.task(t.id);
        expect(task.assignments.map(a => status(task, a))).toEqual(['stopped', 'ready']);
        expect(next.active.size).toBe(0);
        next.close();
    } finally {
        s.close();
    }
});
test('失敗不自動重試也不自動彙整，重派完成後才彙整；同串補交後才解除審查', async () => {
    const { s, t, input, approve } = setup();
    try {
        // Provision an ordinary coordinator conversation without a planning round.
        const co = t.coordinator!;
        co.thread = s.create(t.project, co.island);
        Object.assign(s.thread(co.thread), { task: t.id, role: 'coordinator' });
        approve([input('B', '[[fake:crash once]]')]);
        const b = t.assignments[0];
        await until(() => status(t, b) === 'failed' && !s.active.size);
        // A failed assignment waits for your choice; the coordinator does not summarize on its own.
        expect(t.reportedSignature).toBeUndefined();
        expect(b.attempts.length).toBe(1);
        s.tasks.command({ op: 'action', task: t.id, assignment: b.id, action: 'redispatch' });
        await until(() => status(t, b) === 'done' && t.reportedSignature && !s.active.size);
        const x = { ...input('C'), gate: 'review' as const, deliverables: ['docs/report.md'] };
        s.tasks.command({ op: 'edit', task: t.id, assignments: [b, x] });
        const c = t.assignments[1];
        await until(() => status(t, c) === 'missing' && !s.active.size);
        const r = current(c)!;
        s.send(r.thread, '[[fake:plain deliver:docs/report.md]]', s.thread(r.thread).options);
        expect(status(t, c)).toBe('running');
        await until(() => status(t, c) === 'review');
        expect(r.turns).toHaveLength(2);
        s.tasks.command({
            op: 'action',
            task: t.id,
            assignment: c.id,
            action: 'revise',
            message: '[[fake:plain deliver:docs/report.md]] 再檢查',
        });
        await until(() => status(t, c) === 'review');
        expect(current(c)!.thread).toBe(r.thread);
        s.tasks.command({ op: 'action', task: t.id, assignment: c.id, action: 'pass' });
        await until(() => !s.active.size);
        expect(c.doneBy).toBe('user');
        // Summaries: B done, then B and C done. Missing and in-review states in between send none.
        expect(s.db.logs[co.thread].filter(e => e.kind === 'turn.started')).toHaveLength(2);
        expect(() => s.tasks.command({ op: 'edit', task: t.id, assignments: [x] })).toThrow();
    } finally {
        s.close();
    }
}, 90000);
test('停下一份不自動彙整；只聊天的追問不重送，改了交付物才重送；整個任務可以停下再繼續', async () => {
    const { s, t, input, approve } = setup();
    try {
        const co = t.coordinator!;
        co.thread = s.create(t.project, co.island);
        Object.assign(s.thread(co.thread), { task: t.id, role: 'coordinator' });
        const summaries = () => (s.db.logs[co.thread!] ?? []).filter(e => e.kind === 'turn.started').length;
        const settle = async () => {
            await until(() => !s.active.size);
            await new Promise(r => setTimeout(r, 100));
        };
        // 1a: one assignment stopped by you holds the summary back.
        approve([
            { ...input('A', '[[fake:plain deliver:docs/a.md]]'), deliverables: ['docs/a.md'] },
            input('B', '[[fake:approval]]'),
        ]);
        const [a, b] = t.assignments;
        await until(() => status(t, a) === 'done' && s.active.get(current(b)!.thread)?.approvals.size);
        await s.tasks.command({ op: 'action', task: t.id, assignment: b.id, action: 'stop' });
        await until(() => status(t, b) === 'stopped');
        await settle();
        expect(t.reportedSignature).toBeUndefined();
        expect(summaries()).toBe(0);
        s.tasks.command({
            op: 'action',
            task: t.id,
            assignment: b.id,
            action: 'continue',
            message: '[[fake:plain]]',
        });
        await until(() => status(t, b) === 'done' && t.reportedSignature);
        await settle();
        expect(summaries()).toBe(1);
        // 1b: a follow-up that only talks keeps the summary; one that rewrites a deliverable sends it again.
        const ta = current(a)!.thread;
        s.send(ta, '[[fake:plain]] 繼續', s.thread(ta).options);
        await settle();
        expect(status(t, a)).toBe('done');
        expect(summaries()).toBe(1);
        await new Promise(r => setTimeout(r, 30));
        s.send(ta, '[[fake:plain deliver:docs/a.md]] 再改一次', s.thread(ta).options);
        await until(() => summaries() === 2);
        await settle();
        // 1e: stop the whole task. Nothing dispatches or summarizes until it resumes.
        t.maxParallel = 1;
        s.tasks.command({
            op: 'edit',
            task: t.id,
            assignments: [a, b, input('C', '[[fake:approval]]'), input('D')],
        });
        const [, , c, d] = t.assignments;
        await until(() => s.active.get(current(c)!.thread)?.approvals.size);
        expect(status(t, d)).toBe('queued');
        await s.tasks.command({ op: 'halt', task: t.id });
        await until(() => status(t, c) === 'stopped');
        await settle();
        expect(t.halted?.stopped).toEqual([c.id]);
        expect(status(t, d)).toBe('ready');
        expect(summaries()).toBe(2);
        expect(() => s.tasks.command({ op: 'halt', task: t.id })).toThrow();
        s.tasks.command({ op: 'unhalt', task: t.id });
        expect(t.halted).toBeUndefined();
        expect(current(c)!.kind).toBe('continue');
        await until(() => [a, b, c, d].every(x => status(t, x) === 'done') && summaries() === 3);
        await settle();
        expect(summaries()).toBe(3);
    } finally {
        s.close();
    }
}, 90000);
test('上下文與消耗分開，缺少的欄位不是零，正式值標示來源', () => {
    const ev: Event[] = [];
    const n = new Normalizer(
        (kind, data) => ev.push({ kind, data, seq: ev.length, at: 0, threadId: 's', turnId: 't' }),
        'i',
    );
    n.start('測試');
    expect(ev.at(-1)?.data).toMatchObject({ source: 'estimate' });
    expect(ev.at(-1)?.data.cacheWrite).toBeUndefined();
    n.claude({
        type: 'stream_event',
        event: {
            type: 'message_start',
            message: { id: 'm', usage: { input_tokens: 12, cache_read_input_tokens: 20 } },
        },
    });
    expect(ev.find(e => e.kind === 'context')?.data).toEqual({ source: 'cli-live', used: 32 });
    n.claude({
        type: 'result',
        subtype: 'success',
        usage: { input_tokens: 12, cache_read_input_tokens: 20, output_tokens: 3 },
    });
    expect(ev.at(-2)?.data).toMatchObject({ source: 'cli-final' });
    expect(ledger(ev).total).toEqual({ input: 12, cacheRead: 20, output: 3 });
    const v = {
        totalTokens: 33,
        inputTokens: 30,
        outputTokens: 3,
        cachedInputTokens: 0,
        reasoningOutputTokens: 0,
    };
    n.codex({
        method: 'thread/tokenUsage/updated',
        params: { tokenUsage: { total: v, last: v, modelContextWindow: 90 } },
    });
    expect(ev.at(-2)?.data).toMatchObject({ used: 33, size: 90 });
    expect(ev.at(-1)?.data.source).toBe('cli-live');
});
test('取代預覽、正式值依回合去重、無回報與上下文不計入', () => {
    const ev: Event[] = [];
    const add = (k: Event['kind'], d: Record<string, unknown>, turnId = 't') =>
        ev.push({ threadId: 's', turnId, at: ev.length, seq: ev.length, kind: k, data: d });
    add('usage', { output: 90, estimated: true });
    add('context', { used: 100, size: 500 });
    add('usage', { output: 5, scope: 'final', costUsd: 0.12 });
    add('usage', { output: 5, scope: 'final', costUsd: 0.12 });
    add('usage', { unreported: true }, 'u');
    expect(ledger(ev)).toMatchObject({
        total: { output: 5, costUsd: 0.12 },
        missing: 1,
        ctx: '上下文 100／500',
    });
    expect(ledger(ev).total.input).toBeUndefined();
});
