import { tempDir } from '../fixtures/temp-dir';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { UsagePage } from '../../src/renderer/quota';
import { percentage } from '../../src/renderer/compaction';
import { overview, ledger, usdAmount } from '../../src/shared/ledger';
import { test, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Store, uuid, validSettings, defaults } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { Codex } from '../../src/main/providers/codex';
import { Normalizer } from '../../src/main/providers/normalize';
import {
    normalizeQuota,
    cycle,
    resetAt,
    confirmNeeded,
    stamp,
    countdown,
    observedAge,
} from '../../src/shared/quota';
import {
    aggregate,
    prediction,
    costText,
    turnCost,
    book,
    type TurnRow,
    history,
} from '../../src/shared/history';
import { threadWatch } from '../../src/shared/watch';
import { summary } from '../../src/main/relay';
import type { Event, Thread } from '../../src/shared/types';
import { fresh, current, status } from '../../src/shared/tasks';
import type { Run } from '../../src/main/providers/types';
// Assignment completion also probes repository metadata. Quota tests need no Git process.
vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});
function setup() {
    vi.stubEnv('COOPLAND_FAKE', '1');
    const dir = tempDir(path.resolve('.cache/test/m4-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    const db = testStore(dir),
        s = new Service(db, () => {}),
        project = s.project(dir),
        i = db.settings.islands[0],
        th = s.thread(s.create(project, i.id));
    const mock = {
        send: async (r: Run) => {},
        stop: async (r: Run) => {
            r.n.end('interrupted');
        },
        close: () => {},
    };
    s.pool.set(i.id, mock);
    const start = (budget?: number) => {
        s.send(th.id, '測試', { ...th.options, budget });
        return s.active.get(th.id)!;
    };
    return { s, db, dir, i, th, project, mock, start };
}
const sample = (file: string) =>
    fs
        .readFileSync(path.join('test/fixtures/cli-samples', file + '.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map(x => JSON.parse(x).msg);
const read = (pct: number, at: number | null, allowed: boolean | null = true) => ({
    rateLimits: {
        limitId: 'codex',
        primary: { usedPercent: pct, windowDurationMins: 10080, resetsAt: at == null ? null : at / 1000 },
    },
    ordinaryUsageAllowed: allowed,
});
test('實錄的四個來源、白名單、稀疏更新與跨桶', () => {
    const v = sample('claude-get-usage').at(-1).response.response;
    const q = normalizeQuota('i', 'claude-usage', {
        ...v,
        behaviors: 'private',
        session_usage: 'private',
        rate_limits: {
            ...v.rate_limits,
            seven_day_breakdown: { utilization: 55 },
            spend: { utilization: 44 },
        },
    });
    expect(q.windows).toHaveLength(2);
    expect(q.windows[0]).toEqual({
        labelMsg: { code: 'quota.5Hours' },
        id: 'five_hour',
        label: '5 小時',
        usedPct: 42.5,
        resetsAt: Date.parse(v.rate_limits.five_hour.resets_at),
    });
    expect(JSON.stringify(q)).not.toMatch(/private|breakdown|spend/);
    for (const [status, allowed] of [
        ['allowed', true],
        ['allowed_warning', true],
        ['rejected', false],
        ['other', null],
    ]) {
        const e = normalizeQuota('i', 'claude-event', {
            status,
            unifiedWindows: { five_hour: { utilization: 0.42, resetsAt: 100 } },
        });
        expect(e.allowed).toBe(allowed);
        expect(e.windows[0]).toMatchObject({ usedPct: 42, resetsAt: 100000 });
    }
    for (const [available, pct, locked, allowed] of [
        [true, 99, null, true],
        [true, 100, null, false],
        [true, 3, 'hold', false],
        [false, 100, null, null],
        [null, 0, null, null],
    ])
        expect(
            normalizeQuota('i', 'claude-usage', {
                rate_limits_available: available,
                rate_limits: { five_hour: { utilization: pct, locked_reason: locked } },
            }).allowed,
        ).toBe(allowed);
    const raw = sample('codex-appserver-plain').find(m => m.result?.rateLimits).result;
    raw.rateLimitsByLimitId.extra = {
        limitId: 'extra',
        limitName: '另一桶',
        primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 200 },
    };
    for (const allowed of [true, false, null]) {
        const at = raw.rateLimits.primary.resetsAt * 1000 - 60000;
        const c = normalizeQuota('i', 'codex-read', { ...raw, ordinaryUsageAllowed: allowed }, undefined, at);
        expect(c).toMatchObject({ allowed, resetCredits: 1, plan: 'prolite' });
        const u = normalizeQuota(
            'i',
            'codex-updated',
            {
                rateLimits: { primary: { usedPercent: 100, resetsAt: null }, secondary: null },
                ordinaryUsageAllowed: true,
            },
            c,
            at,
        );
        expect(u.allowed).toBe(allowed);
        expect(u.windows).toHaveLength(2);
        expect(u.windows[0].resetsAt).toBe(raw.rateLimits.primary.resetsAt * 1000);
        expect(u.windows[1]).toEqual({
            labelMsg: expect.objectContaining({ code: 'message.concat' }),
            id: 'extra:primary',
            label: '另一桶 5 小時',
            usedPct: 100,
            resetsAt: 200000,
        });
        expect(resetAt(u)).toBe(u.windows[0].resetsAt);
        expect(confirmNeeded(u, 'max', at)).toBe(true);
        expect(confirmNeeded(u, 'max', at + 60000)).toBe(false);
    }
});
test('提醒的最高級、按週期去重、關閉、保留安全 raw 與讀取錯誤', async () => {
    const { s, i, dir } = setup(),
        at = Date.now() + 3600000,
        send = (pct: number, time = at) => s.limits.update(i.id, 'codex-read', read(pct, time));
    send(96);
    send(97);
    const items = s.monitor.box.items;
    expect(items.map(x => x.key)).toEqual([`quota:${i.id}:primary:${cycle(at)}:95`]);
    send(10, at + 3600000);
    expect(items[0].state).toBe('closed');
    send(82, at + 3600000);
    send(96, at + 3600000);
    expect(items.map(x => x.state)).toEqual(['closed', 'closed', 'open']);
    s.db.settings.quota!.alerts = false;
    send(88, at + 7200000);
    expect(items).toHaveLength(3);
    s.pool.set(i.id, {
        read: async () => {
            throw Error('模擬失敗');
        },
    } as any);
    const q = await s.limits.refresh(i.id, true);
    expect(q).toMatchObject({ error: '模擬失敗', windows: [{ usedPct: 88 }] });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'quota.json'), 'utf8'))[i.id]).toEqual(q);
    expect(fs.readFileSync(path.join(dir, 'raw', 'quota-' + i.id + '.jsonl'), 'utf8')).not.toMatch(
        /accountId|session_usage|behaviors/,
    );
});
test('只有 usageLimitExceeded，或 Claude 拒絕後失敗，才暫停', () => {
    for (const code of ['usageLimitExceeded', 'rateLimitExceeded', 'sessionBudgetExceeded', 'other']) {
        const out: any[] = [];
        new Normalizer((k, d) => out.push([k, d]), 'i').codex({
            method: 'turn/completed',
            params: { turn: { status: 'failed', error: { message: 'quota', codexErrorInfo: code } } },
        });
        expect(out.at(-1)[1].status).toBe(code === 'usageLimitExceeded' ? 'limit' : 'failed');
    }
    for (const [rejected, error, result] of [
        [true, true, 'limit'],
        [true, false, 'completed'],
        [false, true, 'failed'],
    ] as const) {
        const out: any[] = [];
        const n = new Normalizer((k, d) => out.push([k, d]), 'i');
        n.claude({
            type: 'rate_limit_event',
            rate_limit_info: { status: rejected ? 'rejected' : 'allowed' },
        });
        n.claude({ type: 'result', subtype: error ? 'error' : 'success', is_error: error });
        expect(out.at(-1)[1].status).toBe(result);
    }
});
const row = (n: number, extra: Partial<TurnRow> = {}): TurnRow => ({
    thread: 't',
    turn: String(n),
    provider: 'codex',
    island: 'i',
    model: 'model-v1',
    effort: 'max',
    kind: 'chat',
    project: 'p',
    startedAt: n,
    endedAt: n,
    status: 'completed',
    counts: { input: n },
    unreported: false,
    ...extra,
});
test('估計僅最近二十個完成回合、不足退回同島同 effort', () => {
    const rows = [
        row(1),
        row(11),
        row(9, { kind: 'assignment' }),
        row(99, { status: 'failed' }),
        row(111, { status: 'interrupted' }),
        row(87, { status: 'limit' }),
        row(300, { unreported: true }),
        row(500, { effort: 'low' }),
        row(400, { island: 'ii' }),
    ];
    expect(prediction(rows, 'i', 'max', 'chat')).toMatchObject({ n: 3, median: 9, max: 11 });
    expect(prediction(rows.slice(0, 2), 'i', 'max', 'chat')).toBeNull();
    expect(prediction([...rows, row(5)], 'i', 'max', 'chat')).toMatchObject({ median: 5, n: 3, max: 11 });
    expect(
        prediction(
            Array.from({ length: 25 }, (_, n) => row(n)),
            'i',
            'max',
            'chat',
        ),
    ).toMatchObject({ median: 14.5, max: 24, n: 20 });
});
test('只顯示回報金額，舊分攤與無費用回合仍保留 token', () => {
    const unknown = row(1),
        free = row(2, { cliCostUsd: 0 }),
        old = row(3, { cliCostUsd: 9, costEstimated: true });
    expect(turnCost(unknown)).toBe('');
    expect(turnCost(free)).toContain('US$ 0');
    expect(turnCost(old)).toBe('');
    expect(aggregate([unknown, old]).cli).toBeUndefined();
    expect(costText(aggregate([unknown]))).toBe('');
    expect(aggregate([unknown, free, old])).toMatchObject({ reported: 1, cli: 0, counts: { input: 6 } });
    expect(costText(aggregate([unknown, free, old]))).toContain('1 回合有回報費用');
    expect(prediction([unknown, free, old], 'i', 'max', 'chat')?.usd).toBe(0);
    const l = ledger([
        {
            kind: 'usage',
            threadId: 't',
            turnId: 'a',
            at: 1,
            seq: 1,
            data: { input: 2, costUsd: 3, costEstimated: true },
        },
    ]);
    expect(l.total).toEqual({ input: 2 });
    expect(l.live.costUsd).toBeUndefined();
    const costOnly = row(4, { counts: undefined, unreported: true, cliCostUsd: 0.123456 });
    expect(turnCost(costOnly)).toContain('0.1235');
    expect(aggregate([costOnly])).toMatchObject({ reported: 1, cli: 0.123456, missing: 1 });
});
test('舊價目表保留但不計價；帳本呈現費用涵蓋回合與百分比', () => {
    const { s, db, th, dir, i } = setup();
    try {
        const prices = [
            {
                id: uuid(),
                model: 'fixture',
                provider: 'any' as const,
                input: 100,
                output: 100,
                cacheRead: 0,
                cacheWrite: 0,
            },
        ];
        db.configure({ ...db.settings, prices });
        expect(testStore(dir).settings.prices).toEqual(prices);
        for (const usage of [{ input: 1000000 }, { output: 1, costUsd: 0.125 }]) {
            const turn = uuid();
            db.add(th.id, turn, 'turn.started', {});
            db.add(th.id, turn, 'model', { name: 'fixture' });
            db.add(th.id, turn, 'usage', usage);
            db.add(th.id, turn, 'turn.ended', { status: 'completed' });
        }
        const snap = s.snapshot();
        expect(i.provider).toBe('codex');
        snap.quota = {
            [i.id]: normalizeQuota(i.id, 'claude-event', {
                status: 'allowed',
                unifiedWindows: { five_hour: { utilization: 0.29, resetsAt: 100 } },
            }),
        };
        const page = () => renderToStaticMarkup(createElement(UsagePage, { s: snap }));
        expect(page()).not.toContain('71%');
        snap.quota[i.id] = normalizeQuota(i.id, 'codex-read', read(29, Date.now() - 1));
        expect(page()).not.toContain('71%');
        snap.quota[i.id] = normalizeQuota(i.id, 'codex-read', read(29, Date.now() + 3600000));
        const html = page();
        expect(html).not.toMatch(/未定價|價目表|價表估算/);
        expect(html).toContain('71%');
        expect(html).toContain('回報費用的回合數');
        expect(html).toContain('<td>1,000,001</td><td>0.13</td><td>1</td>');
    } finally {
        s.close();
    }
});
test('額度百分比及美元只在顯示時取位', () => {
    const q = normalizeQuota('i', 'claude-event', {
        status: 'allowed',
        unifiedWindows: { five_hour: { utilization: 0.29, resetsAt: 100 } },
    });
    expect(percentage(q.windows[0].usedPct)).toBe('29%');
    expect(q.windows[0].usedPct).toBe(0.29 * 100);
    expect(percentage(100 / 3)).toBe('33.3%');
    expect(usdAmount(0.000001)).toBe('< 0.0001');
    expect(turnCost(row(1, { cliCostUsd: 0.000001 }))).toContain('< US$ 0.0001');
    expect(usdAmount(0.00019, true)).toBe('0.0002');
    expect(usdAmount(1.234567, true)).toBe('1.23');
    expect(usdAmount(1.23)).toBe('1.23');
});
test('CLI 費用、空值與本地日期篩選', () => {
    const now = new Date(2026, 11, 6, 12),
        rows = [
            row(1, { endedAt: +now, counts: { input: 1e6, reasoning: 100 } }),
            row(2, { endedAt: +now, provider: 'claude', cliCostUsd: 0.2 }),
            row(3, { endedAt: +now, model: '' }),
            row(4, { endedAt: +now - 86400000, counts: undefined, unreported: true }),
        ];
    expect(aggregate(rows)).toMatchObject({ n: 4, cli: 0.2, reported: 1, missing: 1 });
    expect(book(rows, 1, 'model', now).groups.map(r => [r.label, r.n])).toEqual([
        ['model-v1', 2],
        ['未知模型', 1],
    ]);
    expect(book(rows, 7, 'project', now).total.n).toBe(4);
});
test.each(['stop', 'warn'] as const)('正式用量才觸發回合上限：%s', action => {
    const { s, start, th } = setup();
    s.db.settings.budgetAction = action;
    const r = start(1000);
    r.n.emit('usage', { source: 'estimate', estimated: true, input: 50000 });
    expect(s.monitor.box.items).toHaveLength(0);
    r.n.emit('usage', { source: 'cli-live', input: 1200 });
    expect(s.monitor.box.items.filter(i => i.kind === 'budget')).toHaveLength(1);
    expect(s.active.has(th.id)).toBe(action === 'warn');
    if (action === 'stop')
        expect(s.limits.last(th)?.data).toMatchObject({
            status: 'interrupted',
            reason: 'budget',
            budget: { cap: 1000, used: 1200, scope: 'turn' },
        });
});
test.each(['completed', 'limit', 'failed'] as const)('預算中斷尚未生效，保留 CLI 的 %s', status => {
    const { s, th, start, mock } = setup();
    const stop = vi.spyOn(mock, 'stop').mockResolvedValue(undefined);
    const r = start(1000);
    r.n.emit('usage', { source: 'cli-live', input: 1200 });
    expect(stop).toHaveBeenCalledOnce();
    r.n.end(status);
    const end = s.limits.last(th)!.data;
    expect(end.status).toBe(status);
    expect(end.reason).not.toBe('budget');
    expect(end.budget).toBeUndefined();
    expect(s.monitor.box.items.find(i => i.kind === 'budget')).toMatchObject({
        state: 'open',
        title: s.monitor.title(th),
    });
    expect(s.limits.waiting(th)).toBe(status === 'limit');
    s.close();
});
test('倒數和觀測時間依分鐘、小時、天切換', () => {
    const now = 1000000000;
    for (const [m, text] of [
        [0, '0 分'],
        [1, '1 分'],
        [59, '59 分'],
        [60, '1 小時 0 分'],
        [1439, '23 小時 59 分'],
        [1440, '1 天 0 小時'],
        [8903, '6 天 4 小時'],
    ] as const)
        expect(countdown(now + m * 60000, now)).toBe(text);
    for (const [m, text] of [
        [0, '剛剛'],
        [59, '59 分鐘前'],
        [60, '1 小時前'],
        [1440, '1 天前'],
    ] as const)
        expect(observedAge(now - m * 60000, now)).toBe(text);
});
function taskSetup() {
    const f = setup(),
        { s, project, i } = f;
    // The fake provider supports fresh()'s high on its default route.
    s.models[i.id] = [{ model: 'fixture', default: true, efforts: ['high'] }];
    const id = s.tasks.command({
            op: 'create',
            project,
            title: '測試',
            goal: '目標',
            island: i.id,
        }) as string,
        t = s.tasks.task(id);
    t.autoDispatch = false;
    const xs = ['A', 'B', 'C'].map(k => ({ ...fresh(i.id, k), title: k, brief: k }));
    s.tasks.command({ op: 'draft', task: id, assignments: xs });
    s.tasks.command({ op: 'approve', task: id });
    return { ...f, t, xs: t.assignments };
}
test.each(['task', 'assignment'] as const)('合計與事前阻擋：%s', scope => {
    const {
        s,
        t,
        xs: [a, b, c],
        i,
        project,
    } = taskSetup();
    (scope === 'task' ? t : a).budget = 1500;
    const ta = s.tasks.launch(t, a, 'dispatch'),
        tb = s.tasks.launch(t, b, 'dispatch'),
        co = t.coordinator!;
    co.thread = s.create(project, i.id);
    Object.assign(s.thread(co.thread), { task: t.id, role: 'coordinator' });
    s.send(co.thread, '測試', co.options);
    const n = s.active.get(ta)!.n;
    n.known.add('input');
    n.set({ ...n.counts, input: 1600 });
    expect(s.active.has(ta)).toBe(false);
    expect(s.active.has(tb)).toBe(scope === 'assignment');
    expect(s.active.has(co.thread)).toBe(scope === 'assignment');
    expect(current(a)?.error).toContain('超出');
    expect(s.monitor.box.items.find(i => i.budget?.scope === scope)?.title).toBe(
        scope === 'task' ? t.title : s.monitor.title(s.thread(ta)),
    );
    expect(() => s.tasks.launch(t, a, 'redispatch')).toThrow('提高上限');
    if (scope === 'task') {
        t.autoDispatch = true;
        s.tasks.advance(t);
        expect(c.attempts).toHaveLength(0);
        expect(() => s.send(co.thread!, '回報', co.options)).toThrow('提高上限');
    }
    s.close();
});
test('交付物沿用起點，重派要求重寫', () => {
    const {
        s,
        t,
        xs: [a],
        dir,
    } = taskSetup();
    a.deliverables = ['report.txt'];
    const th = s.tasks.launch(t, a, 'dispatch');
    fs.writeFileSync(path.join(dir, 'report.txt'), 'ok');
    const at = Date.now() - 2000;
    current(a)!.since = at;
    fs.utimesSync(path.join(dir, 'report.txt'), new Date(at + 1000), new Date(at + 1000));
    s.active.get(th)!.n.end('interrupted');
    s.tasks.launch(t, a, 'continue');
    s.active.get(th)!.n.end('completed');
    expect(current(a)?.status).toBe('completed');
    expect(current(a)?.since).toBe(at);
    const id = s.tasks.launch(t, a, 'redispatch');
    s.active.get(id)!.n.end('completed');
    expect(current(a)?.status).toBe('missing');
    s.close();
});
test.each([true, false, null, 'error'] as const)('已授權續跑僅保留未到限流阻擋：%s', async allowed => {
    const { s, i, th, start } = setup(),
        at = Date.now();
    s.limits.update(i.id, 'codex-read', read(100, at - 100000, false));
    start().n.end('limit');
    const refresh = vi.spyOn(s.limits, 'refresh');
    Object.assign(s.pool.get(i.id)!, {
        read: async () => {
            if (allowed === 'error') throw Error('失敗');
            s.limits.update(
                i.id,
                'codex-read',
                read(allowed === false ? 100 : 10, Date.now() + 3600000, allowed),
            );
        },
    });
    await s.limits.tick(at + 6001);
    expect(refresh).not.toHaveBeenCalled();
    expect(s.active.size).toBe(0);
    await s.quota(i.id, 'refresh');
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(s.active.has(th.id)).toBe(allowed !== false);
    if (allowed !== false) {
        expect(s.db.logs[th.id].at(-2)?.kind).toBeDefined();
        expect(s.db.logs[th.id].filter(e => e.data.auto === 'resume')).toHaveLength(1);
    } else expect(s.limits.executionHeld(i.id)).toBe(true);
    s.close();
});
test('重開重建、停用、24 小時 3 次限制及接力取消', async () => {
    const { s, db, dir, th, i, start, mock } = setup(),
        now = Date.now();
    s.limits.update(i.id, 'codex-read', read(100, now - 100000, false));
    for (let j = 0; j < 3; j++)
        db.add(th.id, uuid(), 'message.done', { auto: 'resume', role: 'user', text: '續跑' });
    start().n.end('limit');
    s.close();
    const next = new Service(testStore(dir), () => {});
    expect(next.pool.size).toBe(0);
    const t = next.thread(th.id);
    next.pool.set(i.id, mock);
    const refresh = vi
        .spyOn(next.limits, 'refresh')
        .mockResolvedValue({ ...next.limits.values[i.id], allowed: true });
    next.resume(t.id, { auto: false });
    await next.limits.tick(now + 10000);
    expect(refresh).not.toHaveBeenCalled();
    next.resume(t.id, { auto: true });
    await next.limits.tick(now + 10000);
    expect(refresh).not.toHaveBeenCalled();
    await next.quota(i.id, 'refresh');
    expect(next.monitor.box.items.find(i => i.kind === 'limit')?.detail).toContain('已達 3 次');
    const d = next.relayDraft(t.id);
    for (const kind of ['budget', 'failed'] as const)
        next.monitor.add({ kind, key: kind + ':test', thread: t.id, title: '測試', detail: '測試' });
    const id = next.relay(t.id, i.id, '編輯後', d.options);
    expect(next.thread(id).relayFrom?.thread).toBe(t.id);
    expect(next.limits.waiting(t)).toBe(false);
    expect(threadWatch(next.snapshot(), t, now).label).toBe(`已交給 ${i.name} 接力`);
    for (const kind of ['limit', 'budget', 'failed'])
        expect(next.monitor.box.items.find(x => x.thread === t.id && x.kind === kind)?.closedBy).toBe('user');
    expect(next.db.logs[id].find(e => e.data.auto === 'relay')?.data.text).toBe('編輯後');
    next.close();
});
test('額度變化本身不觸發派工，既有工作在下一個排程事件推進', async () => {
    const {
        s,
        t,
        xs: [a],
        i,
    } = taskSetup();
    s.limits.update(i.id, 'codex-read', read(100, Date.now() + 60000, false));
    t.autoDispatch = true;
    s.tasks.advance(t);
    expect(current(a)).toBeUndefined();
    s.limits.update(i.id, 'codex-read', read(10, Date.now() + 60000, true));
    await Promise.resolve();
    expect(current(a)).toBeUndefined();
    s.tasks.advance(t);
    expect(current(a)?.status).toBe('running');
    s.close();
});
test('無重置時間的 turn-limit：只等手動確認，不在背景輪詢', async () => {
    const {
        s,
        t,
        xs: [a],
        i,
    } = taskSetup();
    const limits = s.limits;
    limits.update(i.id, 'turn-limit', { provider: 'codex' });
    const q = limits.values[i.id],
        start = q.observedAt,
        min = s.monitor.minute;
    expect(resetAt(q)).toBeNull();
    expect(confirmNeeded(q, 'low')).toBe(true);
    t.autoDispatch = true;
    s.tasks.advance(t);
    expect(current(a)).toBeUndefined();
    let allowed: boolean | null = null;
    const readQuota = vi.spyOn(limits, 'refresh').mockImplementation(async () => {
        limits.update(i.id, 'codex-read', read(5, null, allowed));
        return limits.values[i.id];
    });
    await limits.tick(start + 29 * min);
    expect(readQuota).not.toHaveBeenCalled();
    await limits.tick(start + 30 * min);
    expect(readQuota).not.toHaveBeenCalled();
    await s.quota(i.id, 'refresh');
    expect(current(a)).toBeUndefined();
    limits.update(i.id, 'codex-updated', read(5, null, true));
    s.tasks.advance(t);
    expect(current(a)).toBeUndefined();
    allowed = true;
    await limits.tick(start + 59 * min);
    expect(readQuota).toHaveBeenCalledTimes(1);
    await limits.tick(start + 60 * min);
    expect(readQuota).toHaveBeenCalledTimes(1);
    await s.quota(i.id, 'refresh');
    expect(readQuota).toHaveBeenCalledTimes(2);
    expect(current(a)?.status).toBe('running');
    s.close();
});
test('逐字交接、略過空段落與截斷', () => {
    const { th } = setup();
    th.title = '校對';
    th.options.effort = 'high';
    const at = Date.UTC(2026, 11, 1);
    const rows = (
        [
            ['model', { name: 'fixture' }],
            ['message.done', { role: 'user', text: '寫測試' }],
            ['tool.done', { type: 'fileChange', relativePaths: ['note.md'] }],
            ['tool.done', { type: 'command', target: 'npm test', exitCode: 0 }],
            ['message.done', { role: 'assistant', text: '完成校對' }],
            ['turn.ended', { status: 'limit' }],
        ] as const
    ).map(([kind, data], seq) => ({ kind, data, at, seq, threadId: th.id, turnId: 't' }));
    expect(summary(th, '測試島', rows, [], [], '')).toBe(
        `# 接力交接：校對\n\n原本由 測試島（fixture，effort high）處理，${stamp(at)} 因為額度用盡停下。\n\n## 目標\n寫測試\n\n## 已經做的\n- 改過的檔案：note.md\n- 跑過的指令：npm test（結束碼 0）\n\n## 最後的回覆\n完成校對\n\n## 請你\n先檢查上面列出的檔案現在的內容，再接著完成目標；已經完成的部分不要重做。\n需要更多細節（中間的回覆、完整的指令輸出）時，如果你有 coopland_read_source 工具，可以用它讀原本那串；它是唯讀的。`,
    );
    expect(summary(th, '測試島', [rows[0], rows[5]], [], [], '')).toBe(
        `# 接力交接：校對\n\n原本由 測試島（fixture，effort high）處理，${stamp(at)} 因為額度用盡停下。\n\n## 請你\n先確認目前的狀態，再接著完成目標；已經完成的部分不要重做。\n需要更多細節（中間的回覆、完整的指令輸出）時，如果你有 coopland_read_source 工具，可以用它讀原本那串；它是唯讀的。`,
    );
    const {
            s,
            t,
            xs: [a],
        } = taskSetup(),
        id = s.tasks.launch(t, a, 'dispatch');
    s.active.get(id)!.n.emit('message.done', { role: 'assistant', text: '測'.repeat(2001) });
    s.active.get(id)!.n.end('failed');
    s.db.add(id, 'other', 'message.done', { role: 'assistant', text: '不屬於這份分工' });
    const d = s.relayDraft(id);
    expect(d.text).toContain('已截斷');
    expect(d.text).not.toMatch(/不屬於|## 還沒完成/);
    s.close();
});
test('舊設定補齊，錯誤型別、價格和預算界線拒絕', () => {
    const { dir, db } = setup();
    const legacy = structuredClone(db.settings);
    delete legacy.quota;
    delete legacy.budgetAction;
    delete legacy.prices;
    for (const i of legacy.islands) delete i.turnBudget;
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(legacy));
    const cfg = testStore(dir).settings;
    expect(cfg.quota?.autoResume).toBe(true);
    expect(cfg.islands[0].turnBudget?.max).toBeNull();
    for (const change of [
        { budgetAction: 'off' },
        { prices: [{ model: 'model', input: -1 }] },
        { quota: { ...cfg.quota, alerts: 1 } },
        { quota: { ...cfg.quota, resumeText: 'x'.repeat(2001) } },
    ])
        expect(() => validSettings({ ...cfg, ...change } as any)).toThrow();
    for (const cap of [999, 100000001, 1.1, '5000']) {
        const copy = structuredClone(cfg);
        copy.islands[0].turnBudget!.max = cap as number;
        expect(() => validSettings(copy)).toThrow();
    }
});
const waitFor = async (check: () => boolean) => {
    const until = Date.now() + 6500;
    while (!check()) {
        if (Date.now() > until) throw Error('等待模擬回合逾時');
        await new Promise(r => setTimeout(r, 15));
    }
};
test('Codex starts without a quota query; a manual refresh still reads the account', async () => {
    const { s, i, th } = setup();
    s.pool.clear();
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    const query = vi.spyOn(Codex.prototype, 'read');
    try {
        s.send(th.id, 'fixture', th.options);
        await waitFor(() => !s.active.size);
        expect(query).not.toHaveBeenCalled();
        s.hooks.quota?.(i.id, 'codex-updated', read(28, Date.now() + 3600000));
        expect(s.limits.values[i.id].windows.find(w => w.id === 'primary')?.usedPct).toBe(28);
        expect(query).not.toHaveBeenCalled();
        await s.quota(i.id, 'refresh');
        expect(query).toHaveBeenCalledTimes(1);
        expect(s.limits.values[i.id].source).toBe('codex-read');
    } finally {
        s.close();
    }
});
test.each(['claude', 'codex'] as const)(
    '完整轉接器：主動讀取不開回合、預算中斷、同串續跑：%s',
    async provider => {
        const { s, db, dir, project } = setup();
        s.pool.clear();
        vi.stubEnv('COOPLAND_FAKE_RESET_MS', '180');
        vi.stubEnv('COOPLAND_SCENARIO', 'plain');
        const i = db.settings.islands.find(i => i.provider === provider)!,
            t = s.thread(s.create(project, i.id));
        try {
            const both = await Promise.all([s.limits.refresh(i.id), s.limits.refresh(i.id)]);
            expect(both[0]).toBe(both[1]);
            expect(both[0].allowed).toBe(true);
            expect(db.logs[t.id] ?? []).toHaveLength(0);
            fs.writeFileSync(
                path.join(dir, 'fake-quota.json'),
                JSON.stringify({ [provider]: { usedPct: 85 } }),
            );
            expect((await s.limits.refresh(i.id)).windows).toEqual(both[0].windows);
            s.send(t.id, '[[fake:burn]]', { ...t.options, budget: 200000 });
            await waitFor(() => !s.active.has(t.id));
            expect(s.limits.last(t)?.data).toMatchObject({
                status: 'interrupted',
                reason: 'budget',
                budget: { used: 250000, cap: 200000 },
            });
            const budget = s.monitor.box.items.find(i => i.kind === 'budget')!;
            s.continueBudget(budget.id, 200000);
            await waitFor(() => !s.active.has(t.id));
            expect(budget.state).toBe('closed');
            expect(history(s.snapshot()).some(r => r.thread === t.id && r.model)).toBe(true);
            s.send(t.id, '[[fake:limit-reset]]', { ...t.options, budget: null });
            await waitFor(() => s.limits.waiting(t));
            expect(s.limits.values[i.id]).toMatchObject({ source: 'turn-limit', allowed: false });
            await new Promise(r => setTimeout(r, 240));
            await s.limits.tick(Date.now() + 61000);
            expect(s.limits.waiting(t)).toBe(true);
            await s.quota(i.id, 'refresh');
            await waitFor(() => !s.active.has(t.id));
            expect(db.logs[t.id].filter(e => e.data.auto === 'resume')).toHaveLength(1);
            expect(s.limits.last(t)?.data.status).toBe('completed');
            expect(s.monitor.box.items.find(i => i.kind === 'limit')?.closedBy).toBe('auto');
        } finally {
            s.close();
        }
    },
    14000,
);
test('分工跨島接力保留原串用量、起點與前一 attempt', () => {
    const {
        s,
        t,
        xs: [a],
        db,
        i,
        dir,
    } = taskSetup();
    const old = s.tasks.launch(t, a, 'dispatch');
    const n = s.active.get(old)!.n;
    n.known.add('input');
    n.set({ ...n.counts, input: 380 });
    n.end('limit');
    const first = current(a)!;
    expect(first.status).toBe('paused');
    const dest = db.settings.islands[1];
    s.models[dest.id] = [{ model: 'fixture', default: true, efforts: ['high'] }];
    const th = s.thread(old);
    const receiver = s.relay(old, dest.id, '編輯後的交接', { ...th.options, permission: 'read' });
    expect(s.thread(receiver).options.permission).toBe('read');
    expect(s.db.logs[receiver].find(e => e.kind === 'message.done')?.data).toMatchObject({
        auto: 'relay',
        text: '編輯後的交接',
    });
    expect(first).toMatchObject({ status: 'superseded', previousStatus: 'paused' });
    expect(current(a)).toMatchObject({ kind: 'relay', since: first.since, from: first.id });
    expect(s.limits.totals(t, a)).toBe(380);
    expect(overview(t, s.snapshot()).find(g => g.name === i.name)?.counts.input).toBe(380);
    s.close();
});
test('重開後依暫停時間排隊；同島一份新回應可用於兩串', async () => {
    const { s, db, dir, i, th, project, start, mock } = setup(),
        at = Date.now();
    vi.useFakeTimers();
    vi.setSystemTime(at);
    s.limits.update(i.id, 'codex-read', read(100, at - 100000, false));
    start().n.end('limit');
    vi.setSystemTime(at + 100);
    const t2 = s.thread(s.create(project, i.id));
    s.send(t2.id, '第二串', t2.options);
    s.active.get(t2.id)!.n.end('limit');
    s.close();
    const next = new Service(testStore(dir), () => {}),
        order: string[] = [];
    next.pool.set(i.id, {
        ...mock,
        send: async r => {
            order.push(r.thread.id);
        },
    });
    const refresh = vi.spyOn(next.limits, 'refresh').mockImplementation(async () => {
        next.limits.update(i.id, 'codex-read', read(10, at + 86400000));
        return next.limits.values[i.id];
    });
    await next.limits.tick(at + 4900);
    expect(order).toEqual([]);
    await next.limits.tick(at + 5200);
    expect(refresh).not.toHaveBeenCalled();
    expect(order).toEqual([]);
    await next.quota(i.id, 'refresh');
    expect(order).toEqual([th.id, t2.id]);
    expect(refresh).toHaveBeenCalledTimes(1);
    next.close();
});

function testStore(root: string) {
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    return db;
}
