import { taskCatalog } from '../fixtures/effort-catalog';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import * as claude from '../../src/main/providers/claude';
import { Codex } from '../../src/main/providers/codex';
import { Acp } from '../../src/main/providers/acp';
import * as agy from '../../src/main/providers/agy-usage';
import type { Run } from '../../src/main/providers/types';
import { current, fresh, type Input, status } from '../../src/shared/tasks';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const opened = new Set<Service>();
afterEach(() => {
    for (const s of opened) if (!s.closing) s.close();
    opened.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});
const reset = Date.parse('2026-12-25T02:50:00+08:00');
const due = reset + 60000;
const week = reset + 86400000;
function usage(pct: number, weekly = 5, end = pct === 100 ? reset : Date.now() + 5 * 3600000) {
    return {
        rate_limits_available: true,
        rate_limits: {
            five_hour: { utilization: pct, resets_at: new Date(end).toISOString() },
            seven_day: {
                utilization: weekly,
                resets_at: new Date(Date.now() < week ? week : week + 7 * 86400000).toISOString(),
            },
        },
    };
}
function setup() {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(reset - 7 * 60000);
    const dir = tempDir(path.resolve('.cache/test/wakeup-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    const runs: Run[] = [];
    const send = async (r: Run) => {
        r.beforePrompt?.();
        r.thread.remote ??= uuid();
        runs.push(r);
    };
    vi.spyOn(claude.Claude.prototype, 'send').mockImplementation(send);
    vi.spyOn(Codex.prototype, 'send').mockImplementation(send);
    vi.spyOn(Acp.prototype, 'send').mockImplementation(send);
    const open = () => {
        const db = new Store(dir);
        db.settings.checkpoints.enabled = false;
        const s = new Service(db, () => {});
        taskCatalog(s);
        const native = db.settings.islands.find(i => i.provider === 'claude')!;
        s.models[native.id].push({ model: 'claude-opus-5-5', default: false, efforts: ['max'] });
        for (const model of ['claude-opus', 'claude-sonnet'])
            s.models[native.id].push({ model, default: false, efforts: ['high'] });
        opened.add(s);
        return s;
    };
    const s = open(),
        project = s.project(dir);
    const [codex, native] = s.db.settings.islands;
    const island = native.id;
    const other = {
        ...codex,
        id: uuid(),
        name: '哈基米',
        provider: 'acp' as const,
        preset: 'antigravity',
        args: ['acp'],
    };
    s.db.settings.islands.push(other);
    s.db.configure(s.db.settings);
    const row = (key: string, id = island): Input => ({
        ...fresh(id, key),
        title: key,
        brief: key,
    });
    const create = (...assignments: Input[]) => {
        const task = s.taskCommand({
            op: 'create',
            project,
            title: assignments[0].key,
            goal: 'Test',
        }) as string;
        const t = s.tasks.task(task);
        t.reportToCoordinator = false;
        t.maxParallel = 1;
        s.taskCommand({ op: 'draft', task, assignments });
        s.taskCommand({ op: 'approve', task });
        return t;
    };
    const read = vi.spyOn(claude, 'readClaude').mockImplementation(async (i, _, h) => {
        h.quota!(i.id, 'claude-usage', usage(5));
    });
    const tick = async (at = due, service = s) => {
        vi.setSystemTime(at);
        await service.limits.tick(at);
    };
    const hold = () => s.limits.update(island, 'claude-usage', usage(100));
    return { s, island, native, other, codex, open, row, create, read, hold, tick, runs };
}

test('02:50 重置、02:51 一次查詢：哈基米已接力完成 ART1-D，Claude 只各派一次 ART1-R 和 TASK1-R', async () => {
    const { s, island, other, row, create, read, hold, tick, runs } = setup();
    const art = create(row('ART1-D'), {
        ...row('ART1-R'),
        dependsOn: ['ART1-D'],
        model: 'claude-opus-5-5',
        effort: 'max',
        permission: 'full',
        budget: 25000,
    });
    const [d, review] = art.assignments;
    const source = runs[0].thread;
    hold();
    runs[0].n.end('limit');
    s.resume(source.id, { resetOnce: { turn: current(d)!.turns.at(-1)!, at: due } });
    const task = create(row('TASK1-R'));
    const dest = s.relay(source.id, other.id, '接力', { model: '', effort: '', permission: 'ask' });
    expect(source.resetOnce).toBeUndefined();
    expect(s.snapshot().quotaWakeups![0].assignments.map(a => a.key)).toEqual(['TASK1-R']);
    s.active.get(dest)!.n.end('completed');
    await Promise.resolve();
    expect(status(art, d)).toBe('done');
    expect([review, task.assignments[0]].every(a => !current(a))).toBe(true);
    const groups = s.snapshot().quotaWakeups!;
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ island, at: due, status: 'scheduled' });
    expect(groups[0].assignments.map(a => a.key).sort()).toEqual(['ART1-R', 'TASK1-R']);
    await tick(reset);
    await tick(due - 1);
    expect(read).not.toHaveBeenCalled();
    await Promise.all([tick(), tick()]);
    await tick(due + 15000);
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs.map(r => r.thread.assignment)).toEqual([
        d.id,
        d.id,
        ...groups[0].assignments.map(a => a.assignment),
    ]);
    expect(current(d)?.thread).toBe(dest);
    expect(current(review)?.kind).toBe('dispatch');
    expect(s.active.get(current(review)!.thread)?.options).toMatchObject({
        model: 'claude-opus-5-5',
        effort: 'max',
        permission: 'full',
    });
    expect(review.budget).toBe(25000);
    expect(s.snapshot().quotaWakeups).toEqual([]);
});

test.each([true, false])('手動與時鐘同時查詢共用一個請求，手動先開始=%s', async manualFirst => {
    const { s, row, create, read, hold, tick, island, runs } = setup();
    hold();
    create(row('A'));
    create(row('B'));
    vi.setSystemTime(due);
    let deliver!: () => void;
    read.mockImplementation(
        (i, _, h) =>
            new Promise<void>(resolve => {
                deliver = () => {
                    h.quota!(i.id, 'claude-usage', usage(2));
                    resolve();
                };
            }),
    );
    const manual = () => s.quota(island, 'refresh');
    const pending = manualFirst ? [manual(), tick()] : [tick(), manual()];
    expect(s.snapshot().quotaWakeups![0].status).toBe('checking');
    deliver();
    await Promise.all(pending);
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(2);
});
test('只因等待額度才查：前置在睡眠跨過重置後才通過，重開補查，名額滿時不重讀', async () => {
    const { s, row, create, read, hold, tick, codex, open, runs } = setup();
    hold();
    const t = create(
        { ...row('D', codex.id), gate: 'review' },
        ...['A', 'B'].map(k => ({ ...row(k), dependsOn: ['D'] })),
    );
    runs[0].n.end('completed');
    await tick(due + 30000);
    expect(read).not.toHaveBeenCalled();
    t.assignments[0].doneBy = 'user';
    s.tasks.save();
    s.close();
    const next = open();
    await tick(due + 120000, next);
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(2);
    await tick(due + 130000, next);
    runs[1].n.end('completed');
    await Promise.resolve();
    expect(runs).toHaveLength(3);
    expect(read).toHaveBeenCalledTimes(1);
});
test.each(['empty', 'off', 'halt', 'auth', 'disabled', 'cancel', 'budget', 'unknown'] as const)(
    '不自動讀取：%s',
    async mode => {
        const { s, row, create, read, hold, tick, island, native, open } = setup();
        hold();
        if (mode !== 'empty') {
            const task = create(row('A'));
            if (mode === 'off') task.autoDispatch = false;
            if (mode === 'auth') s.tasks.recovery.hold(native);
            if (mode === 'halt') await s.taskCommand({ op: 'halt', task: task.id });
            if (mode === 'disabled') await s.quota(island, { wake: false });
            if (mode === 'cancel') {
                expect(() => s.quota(island, { cancelAt: reset })).toThrow();
                await s.quota(island, { cancelAt: due });
            }
            if (mode === 'budget') {
                task.budget = 1000;
                vi.spyOn(s.limits, 'totals').mockReturnValue(1001);
            }
            if (mode === 'unknown') s.limits.values[island].windows[0].resetsAt = null;
            s.tasks.save();
        }
        await tick();
        if (mode === 'disabled' || mode === 'cancel') {
            s.close();
            const next = open();
            await tick(due + 60000, next);
            expect(next.snapshot().quotaWakeups![0].status).toBe(
                mode === 'cancel' ? 'cancelled' : 'disabled',
            );
            await next.quota(island, 'refresh');
            expect(next.active.size).toBe(1);
            expect(read).toHaveBeenCalledTimes(1);
        } else expect(read).not.toHaveBeenCalled();
    },
);
test('已查過的有效耗盡時窗仍顯示耗盡，不重查也不派工', async () => {
    const { s, island, hold, create, row, tick, runs, read } = setup();
    hold();
    create(row('A'));
    s.db.quotaChecks[island] = { through: due };
    expect(s.snapshot().quotaWakeups![0]).toMatchObject({ at: due, status: 'exhausted' });
    await tick();
    expect(read).not.toHaveBeenCalled();
    expect(runs).toHaveLength(0);
});
test.each(['failed', 'auth', 'weekly', 'same', 'expired', 'partial'] as const)(
    '已准派工到點只試一次，真實認證阻擋與未到的週限仍暫停：%s',
    async mode => {
        const { s, row, create, read, hold, tick, open, runs } = setup();
        hold();
        create(row('A'));
        read.mockImplementationOnce(async (i, _, h) => {
            if (mode === 'failed' || mode === 'auth')
                throw Error(mode === 'auth' ? '401 Unauthorized' : 'offline');
            h.quota!(
                i.id,
                'claude-usage',
                mode === 'partial'
                    ? { rate_limits_available: true }
                    : mode === 'weekly'
                      ? usage(5, 100)
                      : mode === 'expired'
                        ? usage(5, 5, reset)
                        : usage(100),
            );
        });
        await tick();
        s.close();
        const next = open();
        await tick(due + 60000, next);
        expect(read).toHaveBeenCalledTimes(1);
        if (mode !== 'auth' && mode !== 'weekly') {
            expect(runs).toHaveLength(1);
            expect(next.snapshot().quotaWakeups).toHaveLength(0);
            return;
        }
        expect(runs).toHaveLength(0);
        const group = next.snapshot().quotaWakeups![0];
        if (mode === 'weekly') expect(group).toMatchObject({ weekly: true, at: week + 60000 });
        else expect(group.status).toBe('auth');
    },
);
test('原生 Codex 可預約暫停分工，同島待派與暫停共用到期讀取；ACP 不得開啟暫停自動續跑', async () => {
    const { s, other, codex, row, create, tick, runs } = setup();
    expect(() => s.quota(other.id, { timedResume: true })).toThrow();
    await s.quota(codex.id, { timedResume: true });
    create(row('A', codex.id));
    s.limits.update(codex.id, 'codex-read', {
        ordinaryUsageAllowed: false,
        rateLimits: { primary: { usedPercent: 100, resetsAt: reset / 1000 } },
    });
    runs[0].n.end('limit');
    expect(runs[0].thread.resetOnce).toMatchObject({ at: due, timed: true });
    create(row('B', codex.id));
    const read = vi.spyOn(Codex.prototype, 'read').mockImplementation(async () => {
        s.limits.update(codex.id, 'codex-read', { ordinaryUsageAllowed: true });
    });
    await tick(due - 1);
    expect(read).not.toHaveBeenCalled();
    await tick();
    await tick(due + 15000);
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(3);
    expect(runs.filter(r => r.thread.id === runs[0].thread.id)).toHaveLength(2);
});
test('Codex 只採普通額度視窗，null 不得視為可用', async () => {
    const { s, codex, row, create, tick, runs } = setup();
    s.limits.update(codex.id, 'codex-read', {
        ordinaryUsageAllowed: false,
        rateLimits: { primary: { usedPercent: 100, resetsAt: reset / 1000 } },
        rateLimitsByLimitId: { extra: { primary: { usedPercent: 100, resetsAt: week / 1000 } } },
    });
    create(row('A', codex.id));
    const read = vi.spyOn(Codex.prototype, 'read').mockImplementation(async () => {
        s.limits.update(codex.id, 'codex-read', { ordinaryUsageAllowed: null });
    });
    await tick();
    await tick(due + 15000);
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(1);
    expect(s.limits.values[codex.id].allowed).toBeNull();
    s.limits.update(codex.id, 'codex-read', { ordinaryUsageAllowed: true });
    await Promise.resolve();
    expect(runs).toHaveLength(1);
});
test.each(['fresh', 'missing', 'expired'])('Antigravity 只確認同一模型群組：%s', async mode => {
    const { s, other, row, create, tick, runs } = setup();
    const bucket = (id: string, remaining_fraction: number, end = reset) => ({
        id,
        window: 'weekly',
        remaining_fraction,
        reset_time: new Date(end).toISOString(),
    });
    const otherFamily = bucket('3p-weekly', 0, week);
    s.limits.update(other.id, 'agy-usage', [
        { name: 'test', buckets: [bucket('gemini-weekly', 0), otherFamily] },
    ]);
    const t = create({ ...row('A', other.id), model: 'gemini-4-carbon', effort: '' });
    const read = vi.spyOn(agy, 'readAgy').mockResolvedValue([
        {
            name: 'test',
            buckets:
                mode === 'missing'
                    ? [otherFamily]
                    : [otherFamily, bucket('gemini-weekly', 0.8, mode === 'fresh' ? week : reset)],
        },
    ]);
    vi.setSystemTime(reset);
    s.tasks.advance(t);
    expect(runs).toHaveLength(0);
    await tick();
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(1);
    expect(s.limits.held(other.id, 'gemini-4-carbon')).toBe(mode !== 'fresh');
    expect(s.limits.held(other.id, 'claude-opus')).toBe(true);
});

test('對話預約與新分工共享讀取，不代跑只允許手動刷新或已明確停用的對話', async () => {
    const { s, row, create, read, hold, tick, runs } = setup();
    const conversations = ['A', 'B', 'C'].map(k => create(row(k)));
    hold();
    for (const r of runs) r.n.end('limit');
    const [once, manual, off] = runs.map(r => r.thread);
    s.resume(off.id, { auto: false });
    s.resume(manual.id, { auto: true });
    s.resume(once.id, { resetOnce: { turn: current(conversations[0].assignments[0])!.turns[0], at: due } });
    const waiting = create(row('D'));
    await tick();
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs.slice(3).map(r => r.thread.id)).toEqual([once.id, current(waiting.assignments[0])!.thread]);
    expect(s.limits.waiting(manual)).toBe(true);
    expect(s.limits.waiting(off)).toBe(true);
});
test.each(['cancel', 'disable', 'stop', 'full', 'interrupt'] as const)('檢查進行中變更：%s', async mode => {
    const { s, island, codex, row, create, read, hold, tick, open, runs } = setup();
    hold();
    // Startup can fill the newly released slot before open() returns.
    s.hooks.models(island, s.models[island]);
    const task = create(row('A'), row('B', codex.id));
    runs[0].n.end('completed');
    await Promise.resolve();
    let deliver!: () => void;
    read.mockImplementation(
        (i, _, h) =>
            new Promise<void>(resolve => {
                deliver = () => {
                    h.quota!(i.id, 'claude-usage', usage(2));
                    resolve();
                };
            }),
    );
    const pending = tick();
    if (mode === 'cancel') await s.quota(island, { cancelAt: due });
    if (mode === 'disable') await s.quota(island, { wake: false });
    if (mode === 'stop') await s.taskCommand({ op: 'halt', task: task.id });
    if (mode === 'full') s.tasks.launch(task, task.assignments[1], 'redispatch');
    if (mode === 'interrupt') s.close();
    deliver();
    await pending;
    if (!s.closing) {
        s.tasks.advance(task);
        s.close();
    }
    expect(current(task.assignments[0])).toBeUndefined();
    const next = open();
    await tick(due + 60000, next);
    expect(read).toHaveBeenCalledTimes(1);
    expect(next.active.size).toBe(mode === 'full' ? 1 : 0);
    if (mode === 'full') expect(current(next.tasks.task(task.id).assignments[0])?.kind).toBe('dispatch');
});
test('其他 ACP 不推測配額，不啟動查詢或自動派發', async () => {
    const { s, other, row, create, tick, runs } = setup();
    const custom = { ...other, id: uuid(), exe: 'custom', preset: undefined };
    s.db.settings.islands.push(custom);
    s.limits.update(custom.id, 'turn-limit', { provider: 'acp' });
    create({ ...row('A', custom.id), effort: '' });
    const read = vi.spyOn(s.limits, 'refresh');
    await tick();
    expect(s.snapshot().quotaWakeups![0].status).toBe('unsupported');
    expect(read).not.toHaveBeenCalled();
    expect(runs).toHaveLength(0);
});
test('被動更新不能取代確認；失敗後手動刷新仍可派工，新一輪可重新預約', async () => {
    const { s, row, create, read, hold, tick, island, runs } = setup();
    hold();
    create(row('A'));
    s.limits.update(island, 'claude-event', { status: 'allowed', unifiedWindows: {} });
    read.mockRejectedValueOnce(Error('offline'));
    await tick();
    expect(runs).toHaveLength(1);
    await s.quota(island, 'refresh');
    expect(runs).toHaveLength(1);
    s.limits.update(island, 'claude-usage', usage(5, 100));
    create(row('B'));
    expect(s.snapshot().quotaWakeups![0]).toMatchObject({ status: 'scheduled', at: week + 60000 });
    await tick(week + 60000);
    expect(read).toHaveBeenCalledTimes(3);
    expect(runs).toHaveLength(2);
});
test('Claude 只使用原模型適用的視窗，另一模型的週額度不得阻擋本次確認', async () => {
    const { s, island, row, create, read, tick, runs } = setup();
    const data = (pct: number) => {
        const q = usage(pct);
        return {
            ...q,
            rate_limits: {
                ...q.rate_limits,
                seven_day_opus: { utilization: 100, resets_at: new Date(week).toISOString() },
            },
        };
    };
    s.limits.update(island, 'claude-usage', data(100));
    create({ ...row('A'), model: 'claude-sonnet' });
    create({ ...row('B'), model: 'claude-opus' });
    expect(
        s
            .snapshot()
            .quotaWakeups!.map(g => g.at)
            .sort(),
    ).toEqual([due, week + 60000]);
    read.mockImplementationOnce(async (i, _, h) => {
        h.quota!(i.id, 'claude-usage', data(5));
    });
    await tick();
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs.map(r => r.options.model)).toEqual(['claude-sonnet']);
    expect(s.snapshot().quotaWakeups![0].assignments[0].key).toBe('B');
});
