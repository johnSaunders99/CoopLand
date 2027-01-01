import { taskCatalog } from '../fixtures/effort-catalog';
import { afterEach, expect, test, vi } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import { tempDir } from '../fixtures/temp-dir';
import { Store, uuid } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { Claude } from '../../src/main/providers/claude';
import { fresh, current } from '../../src/shared/tasks';
import { resetCheckAt } from '../../src/shared/reset-once';
import type { Thread } from '../../src/shared/types';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const opened = new Set<Service>();
function open(dir: string) {
    const db = new Store(dir);
    db.settings.checkpoints.enabled = false;
    const s = new Service(db, () => {});
    taskCatalog(s);
    const native = db.settings.islands.find(i => i.provider === 'claude')!;
    s.models[native.id].push({ model: 'claude-opus-5-5', default: false, efforts: ['max'] });
    opened.add(s);
    return s;
}
afterEach(() => {
    for (const s of opened) if (!s.closing) s.close();
    opened.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
});
function quota(pct: number, end: number, week = 6) {
    return {
        rate_limits_available: true,
        rate_limits: {
            five_hour: { utilization: pct, resets_at: new Date(end).toISOString() },
            seven_day: { utilization: week, resets_at: new Date(end + 86400000).toISOString() },
        },
    };
}
function setup() {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.stubEnv('COOPLAND_FAKE', '1');
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    const dir = tempDir(path.resolve('.cache/test/once-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    vi.spyOn(Claude.prototype, 'send').mockResolvedValue(undefined);
    const s = open(dir);
    const project = s.project(dir);
    const island = s.db.settings.islands.find(i => i.provider === 'claude')!.id;
    const id = s.tasks.command({ op: 'create', project, title: '測試', goal: '測試', island }) as string;
    const task = s.tasks.task(id);
    task.autoDispatch = false;
    task.reportToCoordinator = false;
    task.maxParallel = 1;
    s.tasks.command({
        op: 'draft',
        task: id,
        assignments: ['A', 'B', 'C'].map(key => ({
            ...fresh(island, key),
            brief: key,
            title: key,
            model: 'claude-opus-5-5',
            effort: 'max',
            permission: 'full' as const,
        })),
    });
    s.tasks.command({ op: 'approve', task: id });
    const end = Date.now() + 600000;
    const launch = (i: number) => s.thread(s.tasks.launch(task, task.assignments[i], 'dispatch'));
    const pause = (i: number) => {
        const t = launch(i);
        s.limits.update(island, 'claude-usage', quota(100, end));
        s.active.get(t.id)!.n.end('limit');
        expect(current(task.assignments[i])?.status).toBe('paused');
        return t;
    };
    const t = pause(0);
    const at = end + 60000;
    const turn = s.limits.last(t)!.turnId!;
    return { s, t, turn, at, end, island, dir, task, pause, launch };
}
function arm(s: Service, t: Thread, at: number | null) {
    s.resume(t.id, { resetOnce: { turn: s.limits.last(t)!.turnId!, at } });
}
function respond(s: Service, data: object) {
    return vi.spyOn(s.limits, 'refresh').mockImplementation(async id => {
        s.limits.update(id, 'claude-usage', data);
        return s.limits.values[id];
    });
}
test('島排程要明確開啟，適用既有及新暫停分工；重置時間異動、重開及重複喚醒只共用一次檢查', async () => {
    const { s, t, turn, at, end, island, dir, pause, task } = setup();
    expect(t.resetOnce).toBeUndefined();
    s.resume(t.id, { auto: false });
    const firstRead = vi.spyOn(s.limits, 'refresh');
    await s.quota(island, { timedResume: true });
    expect(t.resetOnce).toEqual({ turn, at, state: 'armed', timed: true });
    const other = pause(1);
    expect(other.resetOnce).toMatchObject({ at, timed: true });
    const later = at + 120000;
    s.limits.update(island, 'claude-usage', quota(100, end + 120000));
    expect([t.resetOnce?.at, other.resetOnce?.at]).toEqual([later, later]);
    vi.setSystemTime(at);
    await s.limits.tick(at);
    expect(firstRead).not.toHaveBeenCalled();
    s.close();
    vi.setSystemTime(later + 1);
    const next = open(dir);
    expect(next.snapshot().timedResumeIslands).toEqual([island]);
    const read = respond(next, quota(1, later + 18000000));
    await Promise.all([next.limits.tick(Date.now()), next.limits.tick(Date.now())]);
    await next.limits.tick(Date.now());
    expect(read).toHaveBeenCalledTimes(1);
    expect(next.active.size).toBe(1);
    expect(next.tasks.task(task.id).assignments.filter(a => current(a)?.status === 'running')).toHaveLength(
        1,
    );
    expect(
        [next.thread(t.id), next.thread(other.id)].filter(x => x.resetOnce?.state === 'queued'),
    ).toHaveLength(1);
});

test('重置後才開啟會補查舊暫停一次，不拿過期倒數替新中斷排程', async () => {
    const { s, t, at, island, pause } = setup();
    vi.setSystemTime(at + 15000);
    await s.quota(island, { timedResume: true });
    expect(t.resetOnce?.at).toBe(at);
    const newer = pause(1);
    expect(newer.resetOnce).toBeUndefined();
    const read = respond(s, quota(1, at + 18000000));
    await s.limits.tick(Date.now());
    await s.limits.tick(Date.now());
    expect(read).toHaveBeenCalledTimes(1);
    expect(s.active.has(t.id)).toBe(true);
    expect(s.active.has(newer.id)).toBe(false);
});

test('重置時間未知不猜五小時，也不查詢或重新啟動分工', async () => {
    const { s, t, at, island, end } = setup();
    const missing = quota(100, end);
    missing.rate_limits.five_hour.resets_at = '';
    s.limits.update(island, 'claude-usage', missing);
    const read = vi.spyOn(s.limits, 'refresh');
    await s.quota(island, { timedResume: true });
    await s.limits.tick(at + 18000000);
    expect(t.resetOnce).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    expect(s.active.size).toBe(0);
});

test('島排程關閉時保留另行預約的一次續跑，單獨取消的分工不會因後續額度回報復活', async () => {
    const { s, t, at, end, island, pause, dir } = setup();
    arm(s, t, at);
    await s.quota(island, { timedResume: true });
    const b = pause(1);
    arm(s, b, null);
    s.limits.update(island, 'claude-usage', quota(100, end + 180000));
    await s.quota(island, { timedResume: true });
    expect(b.resetOnce).toBeUndefined();
    const c = pause(2);
    expect(c.resetOnce?.timed).toBe(true);
    await s.quota(island, { timedResume: false });
    s.close();
    const next = open(dir);
    expect(next.snapshot().timedResumeIslands).toEqual([]);
    expect(next.thread(t.id).resetOnce).toMatchObject({ at, state: 'armed' });
    expect(next.thread(b.id).resetOnce).toBeUndefined();
    expect(next.thread(c.id).resetOnce).toBeUndefined();
});

test('島排程在查詢中關閉，晚到的成功回覆不會重新啟動', async () => {
    const { s, t, at, island } = setup();
    await s.quota(island, { timedResume: true });
    respond(s, quota(1, at + 18000000));
    vi.setSystemTime(at);
    const checking = s.limits.tick(at);
    expect(t.resetOnce?.state).toBe('checking');
    await s.quota(island, { timedResume: false });
    await checking;
    expect(t.resetOnce).toBeUndefined();
    expect(s.active.size).toBe(0);
});

test('排程只能按新確認的下一個重置點改期，重複同一到期時間不能輪詢', async () => {
    const { s, t, at, end, island } = setup();
    await s.quota(island, { timedResume: true });
    const read = respond(s, quota(100, end + 18000000));
    vi.setSystemTime(at);
    await s.limits.tick(at);
    const later = at + 18000000;
    expect(t.resetOnce).toMatchObject({ at: later, state: 'armed', timed: true });
    await s.limits.tick(at + 15000);
    expect(read).toHaveBeenCalledTimes(1);
    vi.setSystemTime(later);
    await s.limits.tick(later);
    await s.limits.tick(later + 90000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(t.resetOnce).toBeUndefined();
    expect(t.resumeHold).toBeUndefined();
    expect(s.active.has(t.id)).toBe(true);
});

test('既有暫停分工可在換版後預約，重開跨過重置時只讀一次，沿用原串、模型、權限和起點', async () => {
    const { s, t, at, turn, end, dir, task, island, pause } = setup();
    const other = pause(1);
    const first = current(task.assignments[0])!;
    s.close();
    const before = open(dir);
    expect(resetCheckAt(before.limits.values[island])).toBe(at);
    before.resume(t.id, { auto: false });
    arm(before, before.thread(t.id), at);
    expect(before.thread(t.id).resetOnce).toEqual({ turn, at, state: 'armed' });
    const noRead = vi.spyOn(before.limits, 'refresh');
    vi.setSystemTime(end);
    await before.limits.tick(end);
    expect(noRead).not.toHaveBeenCalled();
    before.close();
    vi.setSystemTime(at + 30000);
    // The fake process has a wall clock. Its next 5h boundary can already
    // be stale when the simulated restart advances the host by 11.5 minutes.
    fs.writeFileSync(
        path.join(dir, 'fake-quota.json'),
        JSON.stringify({
            claude: { fiveHourResetsAt: Date.now() + 18000000, resetsAt: Date.now() + 604800000 },
        }),
    );
    const next = open(dir);
    const read = vi.spyOn(next.limits, 'refresh');
    await Promise.all([next.limits.tick(Date.now()), next.limits.tick(Date.now())]);
    await next.limits.tick(Date.now());
    expect(read).toHaveBeenCalledTimes(1);
    expect(next.limits.values[island]).toMatchObject({ source: 'claude-usage', allowed: true });
    expect(next.active.get(t.id)?.options).toMatchObject({
        model: 'claude-opus-5-5',
        effort: 'max',
        permission: 'full',
    });
    expect(next.thread(t.id).resetOnce).toBeUndefined();
    expect(next.thread(t.id).autoResume).toBe(false);
    expect(current(next.tasks.task(task.id).assignments[0])).toMatchObject({
        status: 'running',
        kind: 'resume',
        since: first.since,
        thread: t.id,
    });
    expect(next.limits.waiting(next.thread(other.id))).toBe(true);
    expect(
        next.db.logs[t.id].filter(e => e.kind === 'message.done' && e.data.auto === 'resume'),
    ).toHaveLength(1);
});
test('同島兩份預約共用一次確認，空位釋出前不重讀，釋出後接續原分工', async () => {
    const { s, t, at, pause, launch, task } = setup();
    const other = pause(1),
        busy = launch(2);
    arm(s, t, at);
    arm(s, other, at);
    const read = respond(s, quota(1, at + 18000000));
    vi.setSystemTime(at);
    await s.limits.tick(at);
    await s.limits.tick(at + 15000);
    expect(t.resetOnce?.state).toBe('queued');
    expect(other.resetOnce?.state).toBe('queued');
    const activeRead = s.limits.values[t.island];
    vi.setSystemTime(at + 15000);
    s.limits.update(t.island, 'claude-event', { status: 'allowed' });
    expect(s.limits.values[t.island]).toBe(activeRead);
    s.active.get(busy.id)!.n.end('completed');
    s.tasks.advance(task);
    expect(s.active.has(t.id)).toBe(true);
    expect(other.resetOnce?.state).toBe('queued');
    s.active.get(t.id)!.n.end('completed');
    s.tasks.advance(task);
    expect(s.active.has(other.id)).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
});
test.each(['expired', 'rejected'] as const)(
    'a queued reservation outlives stale readings but not a new refusal: %s',
    async mode => {
        const { s, t, at, launch, task } = setup();
        const busy = launch(1);
        arm(s, t, at);
        const read = respond(s, quota(1, at + 60000));
        vi.setSystemTime(at);
        await s.limits.tick(at);
        expect(t.resetOnce?.state).toBe('queued');
        if (mode === 'expired') vi.setSystemTime(at + 60000);
        else s.limits.update(t.island, 'claude-event', { status: 'rejected' });
        s.limits.update(t.island, 'claude-event', { status: 'allowed' });
        s.active.get(busy.id)!.n.end('completed');
        s.tasks.advance(task);
        expect(s.active.has(t.id)).toBe(mode === 'expired');
        expect(read).toHaveBeenCalledTimes(1);
    },
);

test('已確認的排隊狀態在重開後保留，不重新讀取額度', async () => {
    const { s, t, at, dir, launch } = setup();
    arm(s, t, at);
    launch(1);
    respond(s, quota(10, at + 18000000));
    vi.setSystemTime(at);
    await s.limits.tick(at);
    expect(t.resetOnce?.state).toBe('queued');
    s.close();
    const next = open(dir);
    const read = vi.spyOn(next.limits, 'refresh');
    await next.limits.tick(at + 15000);
    expect(read).not.toHaveBeenCalled();
    expect(next.active.has(t.id)).toBe(true);
});
test('讀取中重開：未送出的原預約仍可續做一次，不重查也不重送', async () => {
    const { s, t, at, dir } = setup();
    arm(s, t, at);
    t.resetOnce!.state = 'checking';
    s.db.save();
    s.close();
    vi.setSystemTime(at);
    const next = open(dir);
    const read = vi.spyOn(next.limits, 'refresh');
    await next.limits.tick(at);
    expect(read).not.toHaveBeenCalled();
    await next.limits.tick(at + 30000);
    expect(next.active.has(t.id)).toBe(true);
    expect(next.thread(t.id).resetOnce).toBeUndefined();
    expect(
        next.db.logs[t.id].filter(e => e.kind === 'message.done' && e.data.auto === 'resume'),
    ).toHaveLength(1);
});
test.each(['cancel', 'halt', 'stale', 'unscheduled', 'manual'] as const)(
    '不替未授權的分工查詢：%s',
    async mode => {
        const { s, t, at, task } = setup();
        const read = vi.spyOn(s.limits, 'refresh');
        if (mode === 'stale') {
            expect(() => s.resume(t.id, { resetOnce: { turn: uuid(), at } })).toThrow();
            expect(() => arm(s, t, at - 5000)).toThrow();
        } else if (mode !== 'unscheduled') {
            arm(s, t, at);
            if (mode === 'cancel') arm(s, t, null);
            if (mode === 'halt') await s.tasks.command({ op: 'halt', task: task.id });
            if (mode === 'manual') s.resume(t.id, { now: true });
        }
        vi.setSystemTime(at);
        await s.limits.tick(at);
        expect(t.resetOnce).toBeUndefined();
        expect(read).not.toHaveBeenCalled();
        expect(s.active.size).toBe(mode === 'manual' ? 1 : 0);
    },
);
test.each(['unknown', 'incomplete', 'exhausted', 'weekly', 'failed', 'daily', 'budget'] as const)(
    '不盲跑、不重試：%s',
    async mode => {
        const { s, t, at, task } = setup();
        arm(s, t, at);
        if (mode === 'daily')
            for (let i = 0; i < 3; i++)
                s.db.add(t.id, uuid(), 'message.done', { auto: 'resume', role: 'user', text: '續跑' });
        if (mode === 'budget') {
            task.budget = 100;
            vi.spyOn(s.limits, 'totals').mockReturnValue(101);
            s.db.settings.budgetAction = 'stop';
        }
        const read =
            mode === 'failed'
                ? vi.spyOn(s.limits, 'refresh').mockRejectedValue(Error('offline'))
                : respond(
                      s,
                      mode === 'unknown'
                          ? {}
                          : mode === 'incomplete'
                            ? { rate_limits_available: true }
                            : quota(
                                  mode === 'exhausted' ? 100 : 5,
                                  at + 18000000,
                                  mode === 'weekly' ? 100 : 6,
                              ),
                  );
        vi.setSystemTime(at);
        await s.limits.tick(at);
        await s.limits.tick(at + 60000);
        expect(read).toHaveBeenCalledTimes(1);
        expect(t.resetOnce).toBeUndefined();
        if (['unknown', 'incomplete', 'failed'].includes(mode)) {
            expect(t.resumeHold).toBeUndefined();
            expect(s.active.has(t.id)).toBe(true);
            expect(Claude.prototype.send).toHaveBeenCalledTimes(2);
            return;
        }
        expect(t.resumeHold?.reason).toBe(
            mode === 'daily' ? 'attempts' : mode === 'budget' ? 'blocked' : 'unknown',
        );
        expect(s.active.size).toBe(0);
    },
);
test.each(['absent', 'timeout', 'old'] as const)(
    '到點原串只送一次；實際被拒保留進度，重開和被動讀數不重送：%s',
    async mode => {
        const { s, t, island, task, dir, at } = setup();
        const first = current(task.assignments[0])!;
        await s.quota(island, { timedResume: true });
        expect(t.resetOnce?.at).toBe(at);
        if (mode === 'absent') delete s.limits.values[island];
        const read = vi.spyOn(s.limits, 'refresh').mockImplementation(async () => {
            if (mode === 'timeout') throw Error('Timed out');
            return s.limits.values[island];
        });
        vi.setSystemTime(at);
        await Promise.all([s.limits.tick(at), s.limits.tick(at)]);
        expect(read).toHaveBeenCalledTimes(1);
        expect(Claude.prototype.send).toHaveBeenCalledTimes(2);
        const resumed = current(task.assignments[0])!;
        expect(resumed).toMatchObject({
            status: 'running',
            thread: t.id,
            kind: 'resume',
            since: first.since,
        });
        const later = at + 18000000;
        s.limits.update(island, 'claude-usage', quota(100, later));
        s.active.get(t.id)!.n.end('limit');
        expect(resumed.status).toBe('paused');
        expect(t.resetOnce).toBeUndefined();
        expect(s.limits.waiting(t)).toBe(true);
        s.close();
        vi.setSystemTime(later + 60000);
        const next = open(dir);
        next.limits.update(island, 'claude-usage', quota(10, later + 18000000));
        await next.limits.tick(Date.now());
        expect(Claude.prototype.send).toHaveBeenCalledTimes(2);
        expect(current(next.tasks.task(task.id).assignments[0])).toMatchObject({
            status: 'paused',
            thread: t.id,
            id: resumed.id,
            since: first.since,
        });
    },
);

test('讀取期間取消：延遲送達的成功回覆不能啟動分工', async () => {
    const { s, t, at } = setup();
    arm(s, t, at);
    const read = respond(s, quota(1, at + 18000000));
    vi.setSystemTime(at);
    const checking = s.limits.tick(at);
    expect(t.resetOnce?.state).toBe('checking');
    arm(s, t, null);
    await checking;
    expect(read).toHaveBeenCalledTimes(1);
    expect(t.resetOnce).toBeUndefined();
    expect(s.active.size).toBe(0);
});

test('預約時間採已滿時窗與拒絕時間的最晚者，不能自行指定時間或增加動作', () => {
    const { s, t, turn, island, end } = setup();
    s.limits.update(island, 'claude-usage', quota(100, end, 100));
    const weekly = end + 86400000;
    expect(resetCheckAt(s.limits.values[island])).toBe(weekly + 60000);
    const later = weekly + 3600000;
    s.limits.update(island, 'claude-event', {
        status: 'rejected',
        resetsAt: later / 1000,
        unifiedWindows: { seven_day: { utilization: 1, resetsAt: weekly / 1000 } },
    });
    const at = later + 60000;
    expect(resetCheckAt(s.limits.values[island])).toBe(at);
    expect(() => arm(s, t, weekly + 60000)).toThrow();
    const request = { turn, at, now: true };
    expect(() => s.resume(t.id, { resetOnce: request })).toThrow();
    arm(s, t, at);
    expect(() => arm(s, t, at)).toThrow();
});
test('島級檢查已停用時只接續已選的暫停回合，不使用尚未結束的舊讀取', async () => {
    const { s, t, at, task } = setup();
    await Promise.resolve(); // Let the original pause finish advancing the board.
    task.maxParallel = 3;
    task.autoDispatch = true;
    await s.quota(t.island, { wake: false });
    arm(s, t, at);
    vi.setSystemTime(at);
    const read = respond(s, quota(2, at + 18000000));
    vi.spyOn(s.limits, 'isReading').mockReturnValueOnce(true);
    await s.limits.tick(at);
    expect(read).not.toHaveBeenCalled();
    expect(t.resetOnce?.state).toBe('armed');
    await s.limits.tick(at + 15000);
    expect(read).toHaveBeenCalledTimes(1);
    expect([...s.active.keys()]).toEqual([t.id]);
    expect(task.assignments.slice(1).every(a => !current(a))).toBe(true);
});
test('確認中停止任務會撤銷預約及收件匣提示，重開並解除停止也不會派發', async () => {
    const { s, t, at, task, dir } = setup();
    arm(s, t, at);
    respond(s, quota(1, at + 18000000));
    vi.setSystemTime(at);
    const checking = s.limits.tick(at);
    const item = s.monitor.box.items.find(i => i.thread === t.id && i.kind === 'limit')!;
    expect(item.detailMsg?.code).toBe('limit.onceChecking');
    await s.tasks.command({ op: 'halt', task: task.id });
    await checking;
    expect(item.detailMsg).toEqual(s.limits.detail(t));
    s.close();
    const next = open(dir);
    next.tasks.command({ op: 'unhalt', task: task.id });
    const read = vi.spyOn(next.limits, 'refresh');
    await next.limits.tick(at + 15000);
    expect(next.thread(t.id).resetOnce).toBeUndefined();
    expect(next.monitor.box.items.find(i => i.id === item.id)?.detailMsg).toEqual(item.detailMsg);
    expect(next.active.size).toBe(0);
    expect(read).not.toHaveBeenCalled();
});
test('分工接力立即撤銷原串預約，不能將授權帶往接手島', async () => {
    const { s, t, at, task } = setup();
    arm(s, t, at);
    const draft = s.relayDraft(t.id);
    s.pool.set(draft.island, { async send() {}, async stop() {}, close() {} });
    const dest = s.relay(t.id, draft.island, draft.text, draft.options);
    expect(t.resetOnce).toBeUndefined();
    expect(s.thread(dest).resetOnce).toBeUndefined();
    expect(current(task.assignments[0])?.thread).toBe(dest);
    const read = vi.spyOn(s.limits, 'refresh');
    vi.setSystemTime(at);
    await s.limits.tick(at);
    expect(read).not.toHaveBeenCalled();
    expect([...s.active.keys()]).toEqual([dest]);
});
test('送達狀態不明時不能預約，排隊中出現送達疑義也不能派發', async () => {
    const { s, t, turn, at, launch } = setup();
    const receipt = {
        id: uuid(),
        kind: 'relay' as const,
        thread: t.id,
        turn,
        fingerprint: '',
        chars: 1,
        state: 'uncertain' as const,
        createdAt: Date.now(),
        updatedAt: Date.now(),
    };
    s.db.state.receipts = [receipt];
    expect(() => arm(s, t, at)).toThrow();
    s.db.state.receipts = [];
    arm(s, t, at);
    const busy = launch(1);
    const read = respond(s, quota(1, at + 18000000));
    vi.setSystemTime(at);
    await s.limits.tick(at);
    expect(t.resetOnce?.state).toBe('queued');
    s.db.state.receipts = [receipt];
    s.active.get(busy.id)!.n.end('completed');
    await Promise.resolve();
    expect(t.resetOnce).toBeUndefined();
    expect(s.active.has(t.id)).toBe(false);
    expect(read).toHaveBeenCalledTimes(1);
});
test('變更原島環境時撤銷預約，不會在另一個設定目錄下自動續跑', async () => {
    const { s, t, at, dir, island } = setup();
    arm(s, t, at);
    const config = structuredClone(s.db.settings);
    config.islands.find(i => i.id === island)!.home = path.join(dir, 'new-profile');
    s.settings(config);
    expect(t.resetOnce).toBeUndefined();
    expect(t.resumeHold?.reason).toBe('blocked');
    const read = vi.spyOn(s.limits, 'refresh');
    vi.setSystemTime(at);
    await s.limits.tick(at);
    expect(read).not.toHaveBeenCalled();
    expect(s.active.size).toBe(0);
});
