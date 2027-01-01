import { taskCatalog } from '../fixtures/effort-catalog';
// RC1 R1 independent acceptance regression (fake clock + fake providers).
// Re-exercises the Q1 recovery matrix (docs/design/rc1-recovery/cases.json) against the
// merged FIX-01 / TASK2-ABC / TASK2-Q / TASK2-E / TASK2-D code with scenarios that the
// owning tasks' tests do not cover in this combination. Product code is not modified.
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Service } from '../../src/main/service';
import { Store, defaults, uuid } from '../../src/main/store';
import * as claude from '../../src/main/providers/claude';
import { Claude } from '../../src/main/providers/claude';
import { Codex } from '../../src/main/providers/codex';
import { Acp } from '../../src/main/providers/acp';
import type { Run } from '../../src/main/providers/types';
import {
    current,
    fresh,
    status,
    type Assignment,
    type Attempt,
    type Input,
    type Task,
} from '../../src/shared/tasks';
import { tr } from '../../src/shared/i18n';
import { boardState, boardStates, canDeleteTask } from '../../src/renderer/task-recovery';
import { TaskPage } from '../../src/renderer/task-page';
import type { QuotaWakeup } from '../../src/shared/quota';
import type { Snapshot, Thread } from '../../src/shared/types';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const live = new Set<Service>();
afterEach(() => {
    for (const s of live) if (!s.closing) s.close();
    live.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

// T0 = 2026-12-27 (Sun) 02:00 local; weekly window ends 02:50; island check at 02:51.
const T0 = Date.parse('2026-12-27T02:00:00+08:00');
const reset = Date.parse('2026-12-27T02:50:00+08:00');
const due = reset + 60000;
const week = reset + 86400000;
const minute = 60000;
function usage(
    pct: number,
    weekly = 5,
    resets = pct === 100 ? reset : Date.now() + 5 * 3600000,
    weeklyResets = week,
) {
    return {
        rate_limits_available: true,
        rate_limits: {
            five_hour: { utilization: pct, resets_at: new Date(resets).toISOString() },
            seven_day: { utilization: weekly, resets_at: new Date(weeklyResets).toISOString() },
        },
    };
}
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function setup(maxParallel = 2) {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(reset - 7 * minute);
    const dir = tempDir(path.resolve('.cache/test/rc1-r1-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    const runs: Run[] = [];
    const send = async (r: Run) => {
        r.beforePrompt?.();
        r.thread.remote ??= uuid();
        r.fixtureHold = true;
        runs.push(r);
    };
    vi.spyOn(Claude.prototype, 'send').mockImplementation(send);
    vi.spyOn(Codex.prototype, 'send').mockImplementation(send);
    vi.spyOn(Acp.prototype, 'send').mockImplementation(send);
    const open = () => {
        const db = new Store(dir);
        db.settings.checkpoints.enabled = false;
        const s = new Service(db, () => {});
        taskCatalog(s);
        const native = db.settings.islands.find(i => i.provider === 'claude')!;
        s.models[native.id].push({ model: 'claude-opus-5-5', default: false, efforts: ['max'] });
        live.add(s);
        return s;
    };
    const s = open();
    const [codex, native] = s.db.settings.islands;
    const island = native.id;
    const row = (key: string, id = island): Input => ({ ...fresh(id, key), title: key, brief: key });
    const create = (...assignments: Input[]) => {
        const task = s.taskCommand({
            op: 'create',
            project: s.project(dir),
            title: assignments[0].key,
            goal: 'Test',
        }) as string;
        const t = s.tasks.task(task);
        t.reportToCoordinator = false;
        t.maxParallel = maxParallel;
        s.taskCommand({ op: 'draft', task, assignments });
        s.taskCommand({ op: 'approve', task });
        return t;
    };
    const read = vi.spyOn(claude, 'readClaude').mockImplementation(async (i, _, h) => {
        h.quota!(i.id, 'claude-usage', usage(5));
    });
    const tick = async (at: number, service = s) => {
        vi.setSystemTime(at);
        await service.limits.tick(at);
    };
    const hold = () => s.limits.update(island, 'claude-usage', usage(100));
    const restart = () => {
        s.close();
        live.delete(s);
        return open();
    };
    return { s, island, codex, native, row, create, read, tick, hold, restart, runs, dir, open };
}

test('RC-01/02 登入受阻：名額釋放、tick 零重試、恢復在原串續做、不超過並行上限', async () => {
    const { s, island, codex, row, create, tick, runs } = setup(2);
    const t = create(row('A'), row('B', codex.id), row('C'));
    const [a, b, c] = t.assignments;
    // A and B fill the two slots; C stays queued, never dispatched into the pending auth failure.
    expect(runs.map(r => r.thread.assignment)).toEqual([a.id, b.id]);
    runs[0].n.emit('message.delta', { role: 'assistant', id: 'part', text: 'partial' });
    runs[0].n.end('failed', '401 Authentication required', 'auth');
    await flush();
    expect(status(t, a)).toBe('auth');
    expect(s.snapshot().loginBlocked).toContain(island);
    for (let at = T0 + minute; at <= T0 + 5 * minute; at += minute) await tick(at);
    expect(runs).toHaveLength(2);
    expect(c.attempts).toHaveLength(0);
    const recovery = s.tasks.recovery;
    const p = recovery.preview({ island });
    expect(p.rows.map(x => [x.assignment, x.action])).toEqual([
        [a.id, 'continue'],
        [c.id, 'dispatch'],
    ]);
    expect(recovery.confirm({ token: p.token, confirmed: true })).toEqual([a.id, c.id]);
    // A resumes on the original thread with unchanged settings; C waits for a free slot.
    expect(runs).toHaveLength(3);
    const resumed = current(a)!;
    expect(resumed).toMatchObject({ kind: 'continue', thread: runs[0].thread.id });
    expect(resumed.since).toBe(a.attempts[0].startedAt);
    expect(runs[2].options).toEqual(runs[0].options);
    expect(status(t, c)).toBe('queued');
    expect(c.attempts).toHaveLength(0);
    // B finishes: C dispatches exactly once; parallelism never exceeds maxParallel=2.
    runs[1].n.end('completed');
    await flush();
    expect(runs).toHaveLength(4);
    expect(runs.map(x => x.thread.assignment)).toEqual([a.id, b.id, a.id, c.id]);
    expect(a.attempts.map(x => x.kind)).toEqual(['dispatch', 'continue']);
    expect([a, b, c].map(x => x.attempts.length)).toEqual([2, 1, 1]);
    // The batch is consumed: no rows left and the token cannot be reused.
    expect(recovery.preview({ island }).rows).toEqual([]);
});

test('RC-09 跨任務共用同島：合併一次讀取、任務層級名額、排隊不重查', async () => {
    const { s, island, row, create, read, tick, runs, hold } = setup();
    hold();
    const t1 = create(row('A1'), row('C1'));
    t1.maxParallel = 1;
    const t2 = create(row('A2'));
    t2.maxParallel = 2;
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
    const check = tick(due);
    // A manual refresh at the same moment shares the single in-flight read.
    const manual = s.quota(island, 'refresh');
    expect(s.snapshot().quotaWakeups![0].status).toBe('checking');
    deliver();
    await Promise.all([check, manual]);
    expect(read).toHaveBeenCalledTimes(1);
    // A1 fills T1's single slot, A2 runs under T2's own slot, C1 queues without a re-read.
    expect(runs.map(r => r.thread.assignment)).toEqual([t1.assignments[0].id, t2.assignments[0].id]);
    expect(status(t1, t1.assignments[1])).toBe('queued');
    runs[0].n.end('completed');
    await flush();
    expect(runs).toHaveLength(3);
    expect(runs[2].thread.assignment).toBe(t1.assignments[1].id);
    expect(read).toHaveBeenCalledTimes(1);
});

test('RC-03 接力後原島恢復：預約撤銷、重開後島級檢查只派未建立對話的分工', async () => {
    const { s, island, codex, row, create, read, tick, runs, hold, restart } = setup();
    const art = create(row('ART1-D'), {
        ...row('ART1-R'),
        dependsOn: ['ART1-D'],
        model: 'claude-opus-5-5',
        effort: 'max',
    });
    const [d] = art.assignments;
    const source = runs[0].thread;
    hold();
    runs[0].n.end('limit');
    s.resume(source.id, { resetOnce: { turn: current(d)!.turns.at(-1)!, at: due } });
    const task = create(row('TASK1-R'));
    const dest = s.relay(source.id, codex.id, '接力', { model: '', effort: '', permission: 'ask' });
    expect(source.resetOnce).toBeUndefined();
    s.active.get(dest)!.n.end('completed');
    await flush();
    expect(status(art, d)).toBe('done');
    expect(current(d)).toMatchObject({ kind: 'relay', thread: dest });
    expect(d.attempts.map(x => x.kind)).toEqual(['dispatch', 'relay']);
    // The relay never carries the source island's quota hold to the destination.
    expect(s.limits.values[codex.id]).toBeUndefined();
    // Reopen before the 02:51 check: the island group persists without the handed-off turn.
    const next = restart();
    const groups = next.snapshot().quotaWakeups!;
    expect(groups).toHaveLength(1);
    expect(groups[0].assignments.map(a => a.key).sort()).toEqual(['ART1-R', 'TASK1-R']);
    expect(groups[0]).toMatchObject({ island, at: due, status: 'scheduled' });
    await tick(due, next);
    await tick(due + 15000, next);
    expect(read).toHaveBeenCalledTimes(1);
    const [d2, review2] = next.tasks.task(art.id).assignments;
    expect(runs.map(r => r.thread.assignment)).toEqual([d.id, d.id, review2.id, task.assignments[0].id]);
    expect(current(d2)!.thread).toBe(dest);
    expect(d2.attempts).toHaveLength(2);
    expect(current(review2)!.kind).toBe('dispatch');
    expect(next.snapshot().quotaWakeups).toEqual([]);
});

test('RC-06 連按兩次恢復共享一次讀取、只續一次；重開後再按零額外派工', async () => {
    const { s, island, row, create, read, tick, runs, hold, restart } = setup();
    const t = create(row('A'));
    const th = runs[0].thread;
    hold();
    runs[0].n.end('limit');
    expect(s.limits.waiting(th)).toBe(true);
    vi.setSystemTime(due);
    await Promise.all([s.quota(island, 'refresh'), s.quota(island, 'refresh')]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(2);
    expect(current(t.assignments[0])).toMatchObject({ kind: 'resume', thread: th.id });
    runs[1].n.end('completed');
    await flush();
    // Restart: the island has no waiters; a further refresh may confirm once but runs nothing.
    const next = restart();
    await next.quota(island, 'refresh');
    expect(read).toHaveBeenCalledTimes(2);
    expect(runs).toHaveLength(2);
    await tick(due + 60000, next);
    expect(runs).toHaveLength(2);
});

test('RC-06 變體：讀取完成前關閉 → 重開不重查，failed 群組改由手動刷新解除', async () => {
    const { s, island, row, create, read, tick, runs, hold, restart } = setup();
    hold();
    create(row('A'));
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
    const pending = tick(due);
    s.close();
    deliver();
    await pending;
    read.mockImplementation(async (i, _, h) => h.quota!(i.id, 'claude-usage', usage(2)));
    const next = restart();
    expect(next.snapshot().quotaWakeups![0].status).toBe('failed');
    await tick(due + 60000, next);
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(0);
    await next.quota(island, 'refresh');
    expect(read).toHaveBeenCalledTimes(2);
    expect(runs).toHaveLength(1);
});

test('RC-06 重開後 appClosed 嘗試只供手動續做：不自動重派、不自動查額度', async () => {
    const { s, island, row, create, read, tick, runs, restart } = setup();
    const t = create(row('A'));
    expect(runs).toHaveLength(1);
    // Persist the remote session, as the provider does when it acknowledges the turn.
    s.db.state.threads.find(x => x.id === runs[0].thread.id)!.remote = uuid();
    s.db.save();
    const next = restart();
    const state = next.tasks.task(t.id);
    const a = state.assignments[0];
    const r = current(a)!;
    expect(r.status).toBe('stopped');
    expect(r.errorMsg).toEqual({ code: 'appClosed' });
    expect(r.failure).toEqual({ reason: 'cli', progress: 'unknown' });
    expect(status(state, a)).toBe('stopped');
    next.tasks.advance(state);
    await tick(due, next);
    expect(read).not.toHaveBeenCalled();
    expect(runs).toHaveLength(1);
    const recovery = next.tasks.recovery;
    const p = recovery.preview({ island, assignments: [a.id] });
    expect(p.rows[0]).toMatchObject({ progress: 'unknown', action: 'continue' });
    expect(recovery.confirm({ token: p.token, confirmed: true })).toEqual([]);
    expect(runs).toHaveLength(1);
    const again = recovery.preview({ island, assignments: [a.id] });
    recovery.confirm({ token: again.token, confirmed: true, uncertain: [a.id] });
    expect(runs).toHaveLength(2);
    expect(current(a)).toMatchObject({ kind: 'continue', thread: r.thread });
});

test('RC-05 未建立對話的分工：重置前零查詢、重置後一分鐘一次檢查、完成後零輪詢', async () => {
    const { s, row, create, read, tick, runs, hold } = setup();
    hold();
    create(row('A'));
    for (let at = T0; at <= reset; at += minute) await tick(at);
    expect(read).not.toHaveBeenCalled();
    expect(runs).toHaveLength(0);
    await tick(due);
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(1);
    runs[0].n.end('completed');
    await flush();
    for (let at = due + minute; at <= due + 10 * minute; at += minute) await tick(at);
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(1);
});

test('RC-08 睡眠喚醒：跨重置休眠後恰好檢查一次，不追補、不連發', async () => {
    const { s, row, create, read, tick, runs, hold } = setup();
    hold();
    create(row('A'));
    // Sleep from 02:30; the machine wakes at 03:10 with no ticks in between.
    await tick(reset - 20 * minute);
    expect(read).not.toHaveBeenCalled();
    await tick(reset + 20 * minute);
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(1);
    await tick(reset + 21 * minute);
    await tick(reset + 22 * minute);
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(1);
});

test('RC-08 變體：重置前短暫休眠不讀取，檢查點才查一次', async () => {
    const { s, row, create, read, tick, runs, hold } = setup();
    hold();
    create(row('A'));
    await tick(reset - 10 * minute);
    await tick(reset - 5 * minute);
    expect(read).not.toHaveBeenCalled();
    await tick(due);
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(1);
});

test('RC-07 跨週重開：舊視窗不直接放行、補查一次；暫停串須新讀取確認才續', async () => {
    const { s, island, row, create, read, tick, runs, hold, restart } = setup(1);
    // Dispatch order follows the key: A (paused, th-1) starts first, B never starts.
    const t = create(row('A'), row('B'));
    const th = runs[0].thread;
    hold();
    runs[0].n.end('limit');
    s.close();
    // Monday 01:00 reopen: the stored resetsAt (Sunday 02:50) has long passed.
    const reopenAt = reset + 22 * 3600000 + 10 * minute;
    const next = restart();
    expect(runs).toHaveLength(1);
    read.mockImplementation(async (i, _, h) => h.quota!(i.id, 'claude-usage', usage(10)));
    await tick(reopenAt, next);
    // Exactly one catch-up read; only the never-started B is dispatched from it.
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(2);
    expect(runs[1].thread.assignment).toBe(t.assignments[1].id);
    // The paused thread is not resumed from the stale window without a fresh reading,
    // and a busy slot never forces it. A manual refresh (the board's prompt) confirms
    // the new window; once A frees the slot the same confirmation resumes th once.
    await next.quota(island, 'refresh');
    expect(runs).toHaveLength(2);
    runs[1].n.end('completed');
    await flush();
    await next.quota(island, 'refresh');
    expect(read).toHaveBeenCalledTimes(3);
    expect(runs).toHaveLength(3);
    expect(runs[2].thread.id).toBe(th.id);
    expect(runs[2].options).toEqual(runs[0].options);
});

test('RC-07 變體 B：新視窗仍滿 → 0 派工並顯示下一個檢查時間', async () => {
    const { s, row, create, read, tick, runs, hold, restart } = setup(1);
    const t = create(row('A'), row('B'));
    hold();
    runs[0].n.end('limit');
    s.close();
    const reopenAt = reset + 22 * 3600000 + 10 * minute;
    const next = restart();
    read.mockImplementation(async (i, _, h) =>
        h.quota!(i.id, 'claude-usage', usage(100, 100, reopenAt + 3600000, week + 604800000)),
    );
    await tick(reopenAt, next);
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(1);
    const group = next.snapshot().quotaWakeups![0];
    expect(group).toMatchObject({ weekly: true });
    expect(group.at).toBeGreaterThan(reopenAt);
    expect(next.tasks.task(t.id).assignments[1].attempts).toHaveLength(0);
});

test('RC-07 變體 C：讀取失敗仍派已到期的分工一次，不代替尚未預約的暫停串', async () => {
    const { s, island, row, create, read, tick, runs, hold, restart } = setup(1);
    const t = create(row('A'), row('B'));
    const th = runs[0].thread;
    hold();
    runs[0].n.end('limit');
    s.close();
    const reopenAt = reset + 22 * 3600000 + 10 * minute;
    const next = restart();
    read.mockRejectedValueOnce(Error('offline'));
    await tick(reopenAt, next);
    expect(runs).toHaveLength(2);
    expect(next.snapshot().quotaWakeups).toHaveLength(0);
    expect(next.tasks.task(t.id).assignments[1].attempts).toHaveLength(1);
    // Refresh cannot duplicate B; the paused thread keeps its slot discipline.
    await next.quota(island, 'refresh');
    expect(runs).toHaveLength(2);
    expect(runs.filter(r => r.thread.assignment === t.assignments[1].id)).toHaveLength(1);
    expect(runs.filter(r => r.thread.id === th.id)).toHaveLength(1);
    runs[1].n.end('completed');
    await flush();
    await next.quota(island, 'refresh');
    expect(runs).toHaveLength(3);
    expect(runs.filter(r => r.thread.id === th.id)).toHaveLength(2);
});

test('RC-10 手動停止不自動重啟；halted 短路；繼續只續被停止的分工', async () => {
    const { s, island, row, create, read, tick, runs, hold } = setup(2);
    const t = create(row('A'), row('B'), row('C'));
    const [a, b, c] = t.assignments;
    await s.taskCommand({ op: 'action', task: t.id, assignment: a.id, action: 'stop' });
    expect(current(a)?.status).toBe('stopped');
    hold();
    runs[1].n.end('limit');
    s.resume(runs[1].thread.id, { resetOnce: { turn: current(b)!.turns.at(-1)!, at: due } });
    await tick(due);
    expect(read).toHaveBeenCalledTimes(1);
    // C dispatches (update microtask) and B resumes (reservation drain), once each;
    // the manually stopped A is untouched.
    expect(runs).toHaveLength(4);
    expect(runs[2].thread.assignment).toBe(c.id);
    expect(runs[3].thread.assignment).toBe(b.id);
    expect(a.attempts).toHaveLength(1);
    runs[3].n.end('completed');
    await flush();
    expect(status(t, b)).toBe('done');
    // Halt the whole task: the island check must short-circuit.
    await s.taskCommand({ op: 'halt', task: t.id });
    expect(status(t, c)).toBe('stopped');
    await tick(due + 10 * minute);
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(4);
    // Continue only resumes what the halt stopped; A stays stopped, B is not redone.
    await s.taskCommand({ op: 'unhalt', task: t.id });
    expect(runs).toHaveLength(5);
    expect(runs[4].thread.assignment).toBe(c.id);
    expect(a.attempts).toHaveLength(1);
    expect(status(t, a)).toBe('stopped');
    expect(b.attempts.map(x => x.kind)).toEqual(['dispatch', 'resume']);
    // Only a manual continue restarts A, on its original thread.
    await s.taskCommand({ op: 'action', task: t.id, assignment: a.id, action: 'continue' });
    expect(runs).toHaveLength(6);
    expect(current(a)).toMatchObject({ kind: 'continue', thread: runs[0].thread.id });
});

test('RC-10 變體：等待期間停用自動派工 → 島級檢查不派，也不自動重新開啟', async () => {
    const { s, row, create, read, tick, runs, hold } = setup();
    hold();
    const t = create(row('A'));
    t.autoDispatch = false;
    s.tasks.save();
    await tick(due);
    expect(read).not.toHaveBeenCalled();
    expect(runs).toHaveLength(0);
    expect(status(t, t.assignments[0])).toBe('ready');
    t.autoDispatch = true;
    s.tasks.save();
    await tick(due + minute);
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(1);
});

test('RC-11 人工核准附註經島級檢查派送一次；缺交付物不得視為完成', async () => {
    const { s, island, row, create, read, tick, runs, hold, dir } = setup();
    const advice = '完整圖集暫不放行';
    const note = '通過，但請修正坐姿';
    const t = create(
        { ...row('ART1-R'), gate: 'review', deliverables: ['review.md'] },
        { ...row('ART1-F'), dependsOn: ['ART1-R'], deliverables: ['atlas.txt'] },
    );
    const [review, final] = t.assignments;
    const file = path.join(dir, 'review.md');
    fs.writeFileSync(file, advice);
    const time = new Date(Date.now() + 1000);
    fs.utimesSync(file, time, time);
    runs[0].n.emit('message.done', { role: 'assistant', id: 'opinion', text: advice });
    runs[0].n.end('completed');
    await flush();
    expect(status(t, review)).toBe('review');
    hold();
    s.taskCommand({ op: 'action', task: t.id, assignment: review.id, action: 'pass', message: note });
    expect(status(t, final)).toBe('ready');
    expect(runs).toHaveLength(1);
    await tick(due);
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(2);
    const text = runs[1].text;
    expect(text).toContain(tr('review.pass'));
    expect(text).toContain(tr('review.priority'));
    expect(text).toContain(note);
    expect(text).toContain(advice);
    expect(text.indexOf(note)).toBeLessThan(text.indexOf(advice));
    runs[1].n.end('completed');
    await flush();
    expect(status(t, final)).toBe('missing');
    expect(() => s.taskCommand({ op: 'action', task: t.id, assignment: final.id, action: 'pass' })).toThrow();
    expect(runs).toHaveLength(2);
});

test('RC-12 異常結束後刪除：crash 不自動重派、未決回執阻刪、處理後刪一次、帳本保留', async () => {
    const { s, island, codex, row, create, tick, runs, restart, dir } = setup(3);
    const t = create(row('A'), row('B'));
    const [a, b] = t.assignments;
    runs[0].n.end('failed', 'the process exited unexpectedly', 'crash');
    await flush();
    expect(current(a)).toMatchObject({
        status: 'failed',
        failure: { reason: 'cli', progress: 'unknown' },
    });
    expect(status(t, a)).toBe('failed');
    s.tasks.advance(t);
    await tick(Date.now() + minute);
    expect(runs).toHaveLength(2);
    // A crash is never part of the login batch and never auto-redispatched.
    expect(s.tasks.recovery.preview({ island }).rows).toEqual([]);
    expect(runs).toHaveLength(2);
    // A relayed conversation with an unsettled receipt cannot be deleted.
    const S = s.thread(s.create(s.project(dir), island));
    s.send(S.id, 'hello', S.options);
    s.active.get(S.id)!.n.emit('usage', { output: 5 });
    s.active.get(S.id)!.n.end('interrupted');
    const dest = s.relay(S.id, codex.id, 'handoff', S.options);
    s.active.get(dest)!.n.end('interrupted');
    const receipt = s.deliveries.rows[0];
    expect(receipt).toMatchObject({ source: S.id, thread: dest, state: 'uncertain' });
    expect(() => s.remove(S.id)).toThrow('DELIVERY_PENDING');
    s.deliveries.action(receipt.id, { action: 'dismiss' });
    s.remove(S.id);
    expect(s.db.state.threads.map(x => x.id)).not.toContain(S.id);
    expect(s.db.state.threads.some(x => x.id === dest)).toBe(true);
    expect(s.db.removedUsage.some(r => r.thread === S.id)).toBe(true);
    // Task deletion still requires every assignment to have ended.
    expect(() => s.taskCommand({ op: 'delete', task: t.id })).toThrow();
    runs[1].n.end('completed');
    await flush();
    expect(status(t, b)).toBe('done');
    s.taskCommand({ op: 'delete', task: t.id });
    const kept = s.db.state.threads.filter(x => x.id === runs[0].thread.id || x.id === runs[1].thread.id);
    expect(kept).toHaveLength(2);
    expect(kept.every(x => !x.task && !x.assignment)).toBe(true);
    // Reopen: nothing revives, the removed-thread ledger is unchanged.
    const removed = s.db.removedUsage;
    const next = restart();
    expect(next.db.state.tasks).toHaveLength(0);
    expect(next.db.state.threads.map(x => x.id)).not.toContain(S.id);
    expect(next.db.removedUsage).toEqual(removed);
    expect(runs).toHaveLength(4);
});

// ─── TASK2-D board: button display must match the underlying engine state ───

function boardFixture() {
    const settings = defaults('zh-TW');
    const island = settings.islands[0].id;
    const item = (key: string): Assignment => ({
        ...fresh(island, key),
        id: key,
        task: 't',
        attempts: [],
        title: 'Title ' + key,
    });
    const a = item('A');
    const task: Task = {
        id: 't',
        title: 'Board',
        goal: 'Goal',
        project: 'p',
        createdAt: 10,
        phase: 'active',
        autoDispatch: true,
        reportToCoordinator: false,
        maxParallel: 2,
        assignments: [a],
    };
    const th = {
        id: 'th',
        task: 't',
        assignment: 'A',
        island,
        project: 'p',
        options: { model: '', permission: 'ask', effort: 'high' },
    } as Thread;
    const r: Attempt = {
        id: 'r',
        kind: 'dispatch',
        n: 1,
        turns: ['turn'],
        thread: 'th',
        startedAt: 10,
        status: 'failed',
    };
    const s = {
        settings,
        state: { projects: [{ id: 'p', path: './' }], tasks: [task], threads: [th] },
        logs: {},
        models: {},
        inbox: [],
        waits: {},
    } as unknown as Snapshot;
    const group: QuotaWakeup = {
        island,
        enabled: true,
        at: 1777777777777,
        manual: 'refresh',
        weekly: false,
        status: 'scheduled',
        assignments: [{ task: 't', assignment: a.id, key: a.key, title: a.title, model: '' }],
    };
    return { s, task, th, a, r, group, island, item };
}

test('TASK2-D 看板：登入受阻的暫停串顯示登入理由而非額度，不提供重派', () => {
    const { s, task, a, r, island } = boardFixture();
    a.attempts = [r];
    r.status = 'paused';
    r.failure = { reason: 'quota', progress: 'partial' };
    s.state.threads[0].resetOnce = { turn: 'turn', at: 1777777777777, state: 'armed' };
    s.loginBlocked = [island];
    const view = boardState(s, task, a);
    expect(view.login).toBe(true);
    expect(view.quota).toBe(true);
    expect(view.label).toBe(tr('recovery.auth'));
    const render = (initialEvidence: boolean) =>
        renderToStaticMarkup(
            createElement(TaskPage, {
                s,
                t: task,
                initialEvidence,
                login: () => {},
                now: 1000,
                act: async () => {},
                open: () => {},
                leave: () => {},
                answer: () => {},
            }),
        );
    const compact = render(false);
    expect(compact).toContain(tr('delivery.login'));
    expect(compact).not.toContain(tr('task.redispatch'));
    const html = render(true);
    expect(html).toContain(tr('board.login'));
    expect(html).not.toContain(tr('task.redispatch'));
});

test('TASK2-D 看板：額度受阻的待派分工顯示等待額度而非可派工；checking 進自動欄、failed 給手動欄', () => {
    const { s, task, a, group, island } = boardFixture();
    s.quotaHolds = [island];
    expect(boardStates(s, task).get(a.id)!.label).toBe(tr('task.waitingForQuotaReset'));
    expect(boardStates(s, task).get(a.id)!.label).not.toBe(tr('engine.readyToDispatch'));
    s.quotaHolds = [];
    s.quotaWakeups = [{ ...group, status: 'checking' }];
    expect(boardState(s, task, a).column).toBe(0);
    s.quotaWakeups = [{ ...group, status: 'failed', at: null }];
    expect(boardState(s, task, a).column).toBe(2);
    expect(boardState(s, task, a).next).toContain(tr('wake.failed'));
});

test('TASK2-D 看板：halted 期間的待派分工不顯示可派工；全部結束才可刪除', () => {
    const { s, task, a, r } = boardFixture();
    a.attempts = [{ ...r, status: 'stopped' }];
    task.halted = { at: 12, stopped: [a.id] };
    const b = boardFixture().a;
    b.id = 'B';
    b.key = 'B';
    task.assignments.push(b);
    expect(canDeleteTask(s, task)).toBe(false);
    expect(boardStates(s, task).get(b.id)!.label).toBe(tr('task.waiting'));
    expect(boardStates(s, task).get(b.id)!.next).toContain(tr('board.staysStopped'));
    expect(boardStates(s, task).get(b.id)!.label).not.toBe(tr('engine.readyToDispatch'));
    task.assignments = [a];
    a.attempts = [{ ...r, status: 'completed' }];
    a.gate = 'auto';
    expect(canDeleteTask(s, task)).toBe(true);
});
