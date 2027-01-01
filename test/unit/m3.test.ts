import { say, tr } from '../../src/shared/i18n';
import { tempDir } from '../fixtures/temp-dir';
import { describe, test, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { threadWatch, watch } from '../../src/shared/watch';
import { quietDefaults, notifyDefaults, type Event, type InboxItem } from '../../src/shared/types';
import { Store, validSettings, uuid, defaults } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { Inbox, NoticeQueue } from '../../src/main/inbox';
import { islandPng } from '../../src/main/island-png';
import { Claude } from '../../src/main/providers/claude';
import type { Run } from '../../src/main/providers/types';
import { fresh, signature, type Task } from '../../src/shared/tasks';
const scratch = () => tempDir(path.resolve('.cache/test/m3-'));
const ev = (kind: Event['kind'], at: number, data: Event['data'] = {}, turnId = 'turn'): Event => ({
    kind,
    at,
    data,
    turnId,
    threadId: 'thread',
    seq: at,
});
const start = ev('turn.started', 0),
    w = (xs: Event[], now = 0) => watch([start, ...xs], now, 10, true);
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
});
test('回合狀態與優先序；回應後重新計時', () => {
    expect(watch([], 123, 10, true).state).toBe('idle');
    expect(w([]).state).toBe('running');
    expect(w([], 10)).toMatchObject({ state: 'quiet', since: 10 });
    expect(w([], 80)).toMatchObject({ state: 'stuck', since: 80 });
    const a = ev('approval.requested', 1, { id: 'a', title: '確認' }),
        q = ev('input.requested', 2, { id: 'q', questions: [{ header: '色彩' }] });
    expect(w([a, q], 900).state).toBe('approval');
    expect(say('zh-TW', w([q], 900).label)).toBe('等你回答：色彩');
    expect(w([a, ev('approval.resolved', 800, { id: 'a' })], 809).state).toBe('running');
    expect(w([q, ev('input.resolved', 800, { id: 'q' })], 880).since).toBe(880);
    expect(say('zh-TW', w([ev('tool.started', 2, { id: 'x', target: 'npm test' })], 33).label)).toBe(
        'npm test 執行中（3 分沒有輸出）',
    );
    for (const [s, state] of Object.entries({
        completed: 'done',
        interrupted: 'stopped',
        failed: 'failed',
        limit: 'limit',
    }))
        expect(w([q, ev('turn.ended', 8, { status: s })], 923)).toMatchObject({ state, since: 8 });
});
test('五級門檻、空白、所有事件與活動例外', () => {
    for (const [effort, threshold] of Object.entries({ ...quietDefaults, '': 8 })) {
        expect(watch([start], threshold * 10 - 1, 10, true, { effort }).state).toBe('quiet');
        expect(watch([start], threshold * 10, 10, true, { effort }).state).toBe('stuck');
    }
    for (const e of [
        ev('message.delta', 79, { text: 'a' }),
        ev('message.done', 79, { role: 'assistant', text: 'done' }),
        ev('reasoning.delta', 79, { count: 5 }),
        ev('tool.started', 79, { id: 'a' }),
        ev('tool.output', 79, { text: 'abc' }),
        ev('tool.done', 79, { id: 'a' }),
        ev('usage', 79, { output: 5 }),
        ev('context', 79, { used: 1 }),
    ])
        expect(w([e], 80).state, e.kind).toBe('running');
    for (const k of [
        'usage',
        'context',
        'instructions',
        'error',
        'message.delta',
        'reasoning.delta',
        'tool.output',
    ] as const)
        expect(w([ev(k, 79)], 80).state, k).toBe('stuck');
    expect(w([ev('activity', 79, { label: '等待回應' })], 80).state).toBe('stuck');
    // A quota update is account news that reaches every conversation on the island, not this turn's progress.
    expect(w([ev('rateLimit', 79)], 80).state).toBe('stuck');
});
for (const provider of ['codex', 'claude'])
    test(provider + '：失敗工具簽章、跨回合和檔案修改', () => {
        const cmd = (n: number, output: string, failed = true) => {
            const d = { id: 'tool' + n, target: `npm   test ${n}`, type: 'command' };
            return provider === 'codex'
                ? [ev('tool.done', n, { ...d, output, exitCode: failed ? 1 : 0 })]
                : [
                      ev('tool.started', n, d),
                      ev('tool.output', n, { id: d.id, text: output }),
                      ev('tool.done', n, { id: d.id, status: failed ? 'failed' : 'completed' }),
                  ];
        };
        const two = [...cmd(1, 'error 123'), ...cmd(2, 'error  42')];
        expect(say('zh-TW', w([...two, ...cmd(3, 'error 9')]).label)).toContain('同樣失敗 3 次');
        expect(w([...two, ...cmd(3, 'different')]).state).not.toBe('loop');
        expect(w([...two, ...cmd(3, 'error 7', false)]).state).not.toBe('loop');
        const edit = ev('tool.done', 3, { type: 'fileChange', status: 'completed' });
        expect(say('zh-TW', w([...two, edit, ...cmd(4, 'error 7')]).label)).toContain('同樣失敗 3 次');
        expect(w([...two, edit, ...cmd(4, 'different')]).state).not.toBe('loop');
        expect(
            w([
                ...two,
                ev('turn.started', 4, {}, 'next'),
                ...cmd(5, 'error 7').map(e => ({ ...e, turnId: 'next' })),
            ]).state,
        ).not.toBe('loop');
    });
function fixture(focused = () => false) {
    const db = testStore(scratch()),
        s = new Service(db, () => {}, focused),
        p = s.project(db.root),
        t = s.thread(s.create(p, db.settings.islands[0].id));
    let alive = true;
    s.pool.set(s.key(t), {
        alive: () => alive,
        send: async () => {},
        stop: async r => r.n.end('interrupted'),
        close: () => {},
    });
    const begin = () => {
        s.send(t.id, '測試', t.options);
        return s.active.get(t.id)!;
    };
    return {
        s,
        db,
        t,
        begin,
        die: () => {
            alive = false;
        },
        items: () => s.monitor.box.items,
    };
}
test('連線心跳不算工作；背景進度按工具用量而非重複快照計算', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    vi.stubEnv('COOPLAND_MINUTE_MS', '100');
    const { s, t, begin, items } = fixture(),
        r = begin();
    const job = (total: number) =>
        r.n.emit('work.updated', {
            id: 'sub',
            type: 'subagent',
            turnId: r.localTurn,
            status: 'running',
            usage: { total },
        });
    job(1);
    for (let at = 1100; at <= 1800; at += 100) {
        vi.setSystemTime(at);
        s.hooks.raw(t.id, 'in', { type: 'keep_alive' });
        s.monitor.tick();
    }
    expect(threadWatch(s.snapshot(), t, Date.now())).toMatchObject({
        state: 'stuck',
        lastContactAt: 1800,
        lastProgressAt: 1000,
    });
    job(2);
    expect(items()[0].state).toBe('closed');
    vi.setSystemTime(2600);
    job(2);
    s.monitor.tick();
    expect(s.monitor.derived(t, Date.now())).toMatchObject({ state: 'stuck', lastProgressAt: 1800 });
    r.n.end('interrupted');
    expect(s.snapshot().lastContact).toEqual({});
    s.close();
});
test('只有心跳仍會停滯；相同快照不關卡、不取消再等等、不重派或停止', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    vi.stubEnv('COOPLAND_MINUTE_MS', '100');
    const { s, t, begin, items } = fixture(),
        r = begin();
    const provider = s.pool.get(s.key(t))!,
        stop = vi.spyOn(provider, 'stop'),
        send = vi.spyOn(provider, 'send');
    const pulse = (at: number) => {
        vi.setSystemTime(at);
        r.n.emit('context', { used: 12 });
        r.n.emit('usage', { output: 2, input: at });
        r.n.emit('tool.updated', { id: 'x', output: 'unchanged' });
        r.n.emit('work.updated', { id: 'child', status: 'running', activity: 'busy', startedAt: at });
        r.n.emit('message.delta', { id: 'msg', text: '' });
        r.n.emit('error', { category: 'network', willRetry: true });
        s.monitor.tick();
        return threadWatch(s.snapshot(), t, at);
    };
    expect(pulse(1000).state).toBe('running');
    expect(pulse(1100).state).toBe('quiet');
    for (let now = 1200; now < 1800; now += 50) pulse(now);
    expect(pulse(1800)).toMatchObject({ state: 'stuck', lastProgressAt: 1000, lastContactAt: 1800 });
    expect(items()[0].detail).toContain('未見進度');
    pulse(1900);
    expect(items()).toHaveLength(1);
    s.monitor.action(items()[0].id, 'wait');
    expect(pulse(2699).state).toBe('quiet');
    expect(pulse(2700).state).toBe('stuck');
    expect(items()[1].state).toBe('open');
    r.n.emit('tool.updated', { id: 'x', output: 'new output' });
    expect(items()[1].state).toBe('closed');
    expect(pulse(3500).state).toBe('running'); // output changed again
    expect(pulse(4300).state).toBe('stuck');
    r.n.emit('input.requested', { id: 'q', questions: [{ question: 'Q' }] });
    r.n.emit('approval.requested', { id: 'a', title: 'A' });
    expect(pulse(5500).state).toBe('approval');
    r.n.emit('approval.resolved', { id: 'a' });
    expect(pulse(6500).state).toBe('question');
    r.n.emit('input.resolved', { id: 'q' });
    expect(pulse(6599).state).toBe('running');
    expect(items().every(i => i.state !== 'open')).toBe(true);
    expect(s.active.get(t.id)).toBe(r);
    expect(stop).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    r.n.end('interrupted');
    expect(threadWatch(s.snapshot(), t, 10000).state).toBe('stopped');
    s.close();
});
test('可能卡住：狀態與收件匣顯示同一條指令，工具結束後回到安靜提示', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const { s, t, begin, items } = fixture(),
        r = begin(),
        prefix = '測'.repeat(39) + '🧪';
    const checkStuck = (label: string) => {
        vi.setSystemTime(Date.now() + 8 * s.monitor.minute);
        s.monitor.tick();
        const w = s.monitor.derived(t, Date.now());
        expect({ ...w, label: say('zh-TW', w.label) }).toMatchObject({ state: 'stuck', label });
        expect(
            items()
                .filter(i => i.state === 'open')
                .map(i => i.detail),
        ).toEqual([label]);
    };
    r.n.emit('tool.started', { id: 'cmd', type: 'command', target: prefix + '不該出現' });
    checkStuck(`可能卡住：${prefix} 已 8 分沒有輸出`);
    r.n.emit('tool.done', { id: 'cmd', status: 'completed' });
    checkStuck('可能卡住：安靜 8 分');
    s.close();
});
test('提問摘要不重複題目；使用者作答或略過、供應者撤回與回合失效分開記錄', () => {
    const { s, begin, items } = fixture(),
        r = begin();
    const ask = (id: string, ...headers: string[]) =>
        r.n.emit('input.requested', {
            id,
            questions: headers.map((header, j) => ({ header, question: '問題 ' + j })),
        });
    ask('answer', 'Color');
    ask('skip', '天數', '地點');
    ask('cancel', '');
    ask('end', '時段');
    r.n.emit('approval.requested', { id: 'permit', title: '需要批准' });
    expect(
        items()
            .filter(i => i.kind === 'question')
            .map(i => i.detail),
    ).toEqual(['Color', '2 題', '1 題', '時段']);
    r.n.emit('input.resolved', { id: 'skip', by: 'user', skipped: true });
    r.n.emit('input.resolved', { id: 'answer', by: 'user', answers: { '問題 0': 'Red' } });
    r.n.emit('input.resolved', { id: 'cancel', by: 'provider', closed: true });
    r.n.emit('approval.resolved', { id: 'permit', by: 'provider', decision: 'closed' });
    r.n.end('completed');
    expect(
        items()
            .filter(i => i.request)
            .map(i => [i.request, i.closedBy]),
    ).toEqual([
        ['answer', 'user'],
        ['skip', 'user'],
        ['cancel', 'auto'],
        ['end', 'auto'],
        ['permit', 'auto'],
    ]);
    s.close();
});
test('changing appearance during a turn keeps its provider and active turn', () => {
    const { s, db, t, begin } = fixture(),
        run = begin(),
        provider = s.pool.get(s.key(t));
    const settings = structuredClone(db.settings);
    settings.islands[0].character = 'sol';
    settings.islands[0].theme = 'forest';
    settings.islandView.scale = 3;
    s.settings(settings);
    expect(s.active.get(t.id)).toBe(run);
    expect(s.pool.get(s.key(t))).toBe(provider);
    s.close();
});
test('unchanged active tick emits a clock, not an index; an alert emits an index once', () => {
    const { s, begin } = fixture();
    begin();
    const push = vi.spyOn(s, 'pushIndex'),
        clock = vi.spyOn(s, 'pushClock');
    const now = Date.now();
    s.monitor.tick(now);
    expect(push).not.toHaveBeenCalled();
    expect(clock).toHaveBeenCalledWith(now);
    s.monitor.tick(now + 10 * s.monitor.minute);
    expect(push).toHaveBeenCalledTimes(1);
    s.monitor.tick(now + 11 * s.monitor.minute);
    expect(push).toHaveBeenCalledTimes(1);
    s.close();
});
test('看門狗：沒有 close 仍以 crash 收尾，回合不自行重啟', () => {
    const { s, t, begin, die, db } = fixture();
    begin();
    die();
    s.monitor.tick();
    expect(s.active.size).toBe(0);
    expect(db.logs[t.id].find(e => e.kind === 'error')?.data).toMatchObject({
        category: 'crash',
        message: '供應者程序已結束，回合沒有收尾',
    });
    expect(db.logs[t.id].filter(e => e.kind === 'turn.ended').map(e => e.data.status)).toEqual(['failed']);
});
test('安靜事件解除、延長門檻、不同提醒鍵、繞圈及回合結束', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    vi.stubEnv('COOPLAND_MINUTE_MS', '100');
    const { s, begin, items } = fixture(),
        r = begin(),
        tick = (at: number) => {
            vi.setSystemTime(at);
            s.monitor.tick();
        };
    tick(1800);
    const first = items()[0];
    expect(first.kind).toBe('stuck');
    s.monitor.action(first.id, 'wait');
    tick(2599);
    expect(items()).toHaveLength(1);
    tick(2600);
    expect(items()[1].key).toMatch(/:2$/);
    r.n.emit('activity', { label: '思考中' });
    expect(items()[1].state).toBe('open');
    r.n.emit('context', { used: 1 });
    expect(items()[1].closedBy).toBe('auto');
    tick(3400);
    r.n.emit('rateLimit', {});
    for (let n = 0; n < 3; n++)
        r.n.emit('tool.done', { id: String(n), target: 'npm test', type: 'command', exitCode: 1 });
    expect(items().at(-1)?.kind).toBe('loop');
    r.n.end('completed');
    expect(
        items()
            .filter(i => i.state === 'open')
            .map(i => i.kind),
    ).toEqual(['done']);
    s.monitor.viewing({ type: 'thread', id: r.thread.id });
    expect(items().at(-1)?.closedBy).toBe('user');
});
// Another conversation on the same Codex island keeps using quota; each update reaches this turn as rateLimit.
test('quota updates from the island neither hold off, close nor cancel "keep waiting" on a stuck card', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    vi.stubEnv('COOPLAND_MINUTE_MS', '100');
    const { s, begin, items } = fixture(),
        r = begin(),
        open = () => items().filter(i => i.state === 'open'),
        tick = (at: number) => {
            vi.setSystemTime(at);
            s.monitor.tick();
        };
    for (const at of [1300, 1600]) {
        tick(at);
        r.n.emit('rateLimit', {});
    }
    tick(1800);
    expect(open().map(i => i.kind)).toEqual(['stuck']);
    r.n.emit('rateLimit', {});
    expect(open().map(i => i.kind)).toEqual(['stuck']);
    s.monitor.action(open()[0].id, 'wait');
    r.n.emit('rateLimit', {});
    tick(2599);
    expect(open()).toHaveLength(0);
    tick(2600);
    expect(open().map(i => i.kind)).toEqual(['stuck']);
    // Real progress in this turn still closes it.
    r.n.emit('context', { used: 1 });
    expect(open()).toHaveLength(0);
    s.close();
});
test('a stuck card stops only the turn it is about', async () => {
    const { s, t, begin } = fixture(),
        r = begin();
    await expect(s.stopTurn(t.id, 'an-earlier-turn')).rejects.toThrow(tr('thread.noActiveTurn'));
    expect(s.active.get(t.id)).toBe(r);
    await s.stopTurn(t.id, r.localTurn!);
    await vi.waitFor(() => expect(s.active.has(t.id)).toBe(false));
    s.close();
});
test('未決請求逐筆結案；焦點內立刻已讀；分工串沒有回合重複項目', () => {
    const { s, t, begin, items } = fixture(() => true);
    s.monitor.viewing({ type: 'thread', id: t.id });
    let r = begin();
    for (const k of ['approval', 'input'] as const) {
        r.n.emit(`${k}.requested`, { id: k, title: '批准', questions: [{ question: '題目' }] });
        r.n.emit(`${k}.resolved`, { id: k });
    }
    r.n.emit('approval.requested', { id: 'end', title: '批准' });
    r.n.end('limit');
    expect(items().map(i => [i.state, i.closedBy])).toEqual([
        ['closed', 'auto'],
        ['closed', 'auto'],
        ['closed', 'auto'],
        ['closed', 'user'],
    ]);
    for (const status of ['completed', 'limit', 'failed']) {
        r = begin();
        t.task = uuid();
        s.db.state.tasks.push({ id: t.task, assignments: [], phase: 'active' } as unknown as Task);
        t.role = 'coordinator';
        r.n.end(status);
        delete t.task;
        delete t.role;
    }
    expect(items()).toHaveLength(4);
});
test('分工狀態、草案與任務的建立和自動結案', () => {
    const { s, db, t, items } = fixture();
    const a = {
            ...fresh(t.island),
            id: uuid(),
            task: uuid(),
            attempts: [
                {
                    id: uuid(),
                    n: 1,
                    kind: 'dispatch' as const,
                    thread: t.id,
                    startedAt: 1,
                    turns: [],
                    status: 'completed' as const,
                },
            ],
        },
        task: Task = {
            id: a.task,
            title: '任務',
            goal: '目標',
            project: t.project,
            phase: 'active',
            createdAt: 1,
            autoDispatch: false,
            maxParallel: 1,
            reportToCoordinator: true,
            coordinator: { island: t.island, thread: t.id, options: t.options },
            assignments: [a],
        };
    db.state.tasks.push(task);
    const assignment = task.assignments[0],
        r = assignment.attempts[0];
    assignment.gate = 'review';
    s.changed();
    expect(items()[0].kind).toBe('review');
    assignment.doneBy = 'user';
    s.changed();
    expect(items()[0].closedBy).toBe('auto');
    expect(items().some(i => i.kind === 'taskDone')).toBe(false);
    task.finishedReport = signature(task);
    s.changed();
    expect(items().at(-1)?.kind).toBe('taskDone');
    s.monitor.viewing({ type: 'task', id: task.id });
    expect(items().at(-1)?.closedBy).toBe('user');
    delete assignment.doneBy;
    for (const [st, kind] of [
        ['missing', 'missing'],
        ['failed', 'failed'],
        ['stopped', 'interrupted'],
    ] as const) {
        r.status = st;
        if (st === 'stopped') r.error = '中斷（App 關閉）';
        r.errorMsg = { code: 'appClosed' };
        s.changed();
        const i = items().find(i => i.kind === kind)!;
        expect(i).toMatchObject({ attempt: r.id, state: 'open' });
        r.status = 'running';
        s.changed();
        expect(i.closedBy).toBe('auto');
    }
    task.phase = 'draft';
    task.draftTurn = 'turn';
    task.draft = { assignments: [] };
    s.changed();
    const item = items().at(-1)!;
    expect(item.kind).toBe('draft');
    task.phase = 'active';
    s.changed();
    expect(item.state).toBe('closed');
    task.phase = 'draft';
    task.draftTurn = 'turn2';
    s.changed();
    const deleted = items().at(-1)!;
    db.state.tasks = [];
    s.changed();
    expect(deleted.closedBy).toBe('auto');
});
const entry = (key: string, kind: InboxItem['kind'] = 'done') => ({ key, kind, title: key, detail: '測試' });
test('同串三回合只留最後一張未讀完成卡；重播與重開不再發通知', () => {
    const { s, db, t, begin, items } = fixture();
    const turns = Array.from({ length: 3 }, () => {
        const r = begin();
        r.n.end('completed');
        return r.localTurn!;
    });
    expect(items().map(i => [i.turn, i.state, i.closedBy])).toEqual([
        [turns[0], 'closed', 'auto'],
        [turns[1], 'closed', 'auto'],
        [turns[2], 'open', undefined],
    ]);
    s.monitor.event(t, turns[0], 'turn.ended', { status: 'completed' });
    expect(
        items()
            .filter(i => i.state === 'open')
            .map(i => i.turn),
    ).toEqual([turns[2]]);
    expect(db.logs[t.id].filter(e => e.kind === 'turn.ended')).toHaveLength(3);
    s.close();
    const created = vi.fn();
    const reopened = new Inbox(db.root, created);
    expect(reopened.items.filter(i => i.state === 'open').map(i => i.turn)).toEqual([turns[2]]);
    expect(created).not.toHaveBeenCalled();
});
test('新完成卡取代排隊中的同串完成通知，正在查看時連舊通知也不彈', () => {
    vi.useFakeTimers();
    const emit = vi.fn();
    const queue = new NoticeQueue(
        () => notifyDefaults,
        () => false,
        emit,
        () => {},
    );
    const box = new Inbox(scratch(), i => queue.add(i));
    const done = (turn: string) => ({ ...entry('done:t:' + turn), thread: 't', turn });
    box.add(done('1'));
    box.add(done('2'));
    expect(box.add(done('1'))).toBe(false);
    vi.advanceTimersByTime(2000);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ keys: ['done:t:2'] }));
    box.add(done('3'));
    box.add(done('4'), true);
    vi.advanceTimersByTime(2000);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(box.items.filter(i => i.state === 'open')).toHaveLength(0);
    expect(box.items.at(-1)?.closedBy).toBe('user');
});
test('完成卡不取代其他對話、任務或其他種類的待辦', () => {
    const box = new Inbox(scratch(), () => {});
    for (const k of ['approval', 'question', 'limit', 'failed', 'delivery', 'taskDone'] as const)
        box.add({ ...entry(k, k), thread: 't' });
    box.add({ ...entry('other'), thread: 'other' });
    box.add({ ...entry('task'), thread: 't', task: 'task' });
    box.add({ ...entry('attempt'), thread: 't', attempt: 'attempt' });
    box.add({ ...entry('old'), thread: 't' });
    box.add({ ...entry('new'), thread: 't' });
    expect(box.items.filter(i => i.state !== 'open').map(i => i.key)).toEqual(['old']);
});
test('舊版累積的完成卡按新增順序收起，最新已讀、其他串、退休鍵和重開狀態正確', () => {
    const root = scratch();
    const created = vi.fn();
    const old = (thread: string, n: number): InboxItem => ({
        ...entry('done:' + thread + ':' + n),
        thread,
        turn: String(n),
        id: uuid(),
        at: 1,
        state: 'open',
    });
    const items = [
        ...Array.from({ length: 692 }, (_, n) => old('t', n)),
        old('other', 0),
        old('viewed', 0),
        { ...old('viewed', 1), state: 'closed', closedBy: 'user', closedAt: 1 },
    ];
    fs.writeFileSync(path.join(root, 'inbox.json'), JSON.stringify({ items, retired: [] }));
    const box = new Inbox(root, created);
    expect(box.items.filter(i => i.state === 'open').map(i => i.key)).toEqual(['done:t:691', 'done:other:0']);
    expect(box.items).toHaveLength(502);
    expect(box.items.some(i => i.key === 'done:t:0')).toBe(false);
    const reopened = new Inbox(root, created);
    expect(reopened.add(old('t', 0))).toBe(false);
    expect(reopened.items).toEqual(box.items);
    expect(created).not.toHaveBeenCalled();
});
test('收件匣重開不補發、未決失效、安靜和繞圈自動結案', () => {
    const root = scratch(),
        created = vi.fn(),
        box = new Inbox(root, created);
    for (const k of ['approval', 'question', 'stuck', 'loop', 'done'] as const) box.add(entry(k, k));
    box.items[4].notifiedAt = 10;
    box.save();
    created.mockClear();
    const reopened = new Inbox(root, created);
    for (const i of reopened.items) reopened.add(entry(i.key, i.kind));
    expect(created).not.toHaveBeenCalled();
    expect(reopened.items.map(i => i.state)).toEqual(['expired', 'expired', 'closed', 'closed', 'open']);
    expect(reopened.items[0].detail).toContain('請求已失效');
    expect(reopened.items[4].notifiedAt).toBe(10);
});
test('500 筆上限只裁已結案，裁掉的鍵也不再建立', () => {
    const root = scratch(),
        b = new Inbox(root, () => {});
    b.items = Array.from({ length: 503 }, (_, n) => ({
        ...entry(String(n)),
        id: uuid(),
        state: n > 500 ? 'open' : 'closed',
        at: n,
        closedAt: n,
    }));
    b.save();
    const next = new Inbox(root, () => {});
    expect(next.items).toHaveLength(502);
    expect(next.items.some(i => i.key === '0')).toBe(false);
    expect(next.add(entry('0'))).toBe(false);
});
test('2 秒合併；焦點、勿擾、已發送過的鍵不補發；音效控制', () => {
    vi.useFakeTimers();
    const prefs = { ...notifyDefaults, sound: false },
        emit = vi.fn();
    let focus = false;
    const q = new NoticeQueue(
            () => prefs,
            () => focus,
            emit,
            () => {},
        ),
        b = new Inbox(scratch(), i => q.add(i));
    b.add(entry('A'));
    vi.advanceTimersByTime(1500);
    b.add(entry('B'));
    expect(emit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(emit).toHaveBeenCalledWith({
        title: '碼嶼 · 2 件需要你',
        body: 'A、B',
        keys: ['A', 'B'],
        silent: true,
        target: { type: 'inbox' },
    });
    q.add(b.items[0]);
    focus = true;
    b.add(entry('F'));
    focus = false;
    prefs.dnd = true;
    b.add(entry('D'));
    prefs.dnd = false;
    vi.advanceTimersByTime(3000);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(b.items[3].notifiedAt).toBeUndefined();
    b.add(entry('E'));
    focus = true;
    vi.advanceTimersByTime(2000);
    expect(emit).toHaveBeenCalledTimes(1);
});
test('M2 設定遷移，M3 嚴格拒絕型別與範圍錯誤', () => {
    const dir = scratch(),
        old = defaults();
    fs.writeFileSync(
        path.join(dir, 'settings.json'),
        JSON.stringify({ rawDays: 2, islands: old.islands.map(({ quietMinutes, ...i }) => i) }),
    );
    const settings = testStore(dir).settings;
    expect(settings).toMatchObject({ rawDays: 2, loopRepeats: 3, notify: notifyDefaults });
    expect(settings.islands[0].quietMinutes).toEqual(quietDefaults);
    for (const value of [0, 241, '12', 1.2])
        expect(() =>
            validSettings({
                ...settings,
                islands: [
                    { ...settings.islands[0], quietMinutes: { ...quietDefaults, high: value as number } },
                ],
            }),
        ).toThrow();
    for (const n of [1, 21, 3.3]) expect(() => validSettings({ ...settings, loopRepeats: n })).toThrow();
    expect(() => validSettings({ ...settings, notify: { ...notifyDefaults, dnd: 0 as any } })).toThrow();
});
test('Claude 提問與樣本逐欄相符；驗證、複選、略過與取消', () => {
    const tape = fs
            .readFileSync('test/fixtures/cli-samples/claude-stream-ask.jsonl', 'utf8')
            .trim()
            .split('\n')
            .map(l => JSON.parse(l).msg),
        req = tape.find(m => m.request?.tool_name === 'AskUserQuestion'),
        expected = tape.find(m => m.response?.response?.updatedInput?.answers),
        { s, t, begin, items } = fixture(),
        run = begin(),
        adapter = new Claude(s.hooks),
        write = vi.fn();
    adapter.wire = { write } as any;
    adapter.run = run;
    adapter.message(req);
    const question = req.request.input.questions[0].question,
        k = req.request_id;
    expect(run.approvals.size).toBe(0);
    expect(items()[0].kind).toBe('question');
    for (const bad of [
        {},
        { X: 'Blue' },
        { [question]: '  ' },
        { [question]: 'X'.repeat(2001) },
        { [question]: 'Blue', X: 'no' },
    ])
        expect(() => s.answer(t.id, k, bad as Record<string, string>)).toThrow();
    s.answer(t.id, k, { [question]: 'Blue' });
    expect(write.mock.lastCall?.[1]).toEqual(expected);
    expect(() => s.answer(t.id, k, null)).toThrow();
    const again = (id: string) =>
        adapter.message({
            ...req,
            request_id: id,
            request: {
                ...req.request,
                input: { questions: [{ ...req.request.input.questions[0], multiSelect: true }] },
            },
        });
    again('multi');
    s.answer(t.id, 'multi', { [question]: 'Red, Blue' });
    expect(write.mock.lastCall?.[1].response.response.updatedInput.answers[question]).toBe('Red, Blue');
    again('skip');
    s.answer(t.id, 'skip', null);
    expect(write.mock.lastCall?.[1].response.response).toEqual({
        behavior: 'deny',
        message: '使用者略過這個問題',
    });
    again('cancel');
    adapter.message({ type: 'control_cancel_request', request_id: 'cancel' });
    expect(items().at(-1)?.state).toBe('closed');
    expect(run.inputs.size).toBe(0);
    expect(s.db.logs[t.id].filter(e => e.kind === 'input.resolved').at(-1)?.data).toEqual({
        id: 'cancel',
        by: 'provider',
        closed: true,
    });
});
test('像素圖：檔頭、尺寸、各區塊 CRC 與解壓後的紅點', () => {
    for (const size of [16, 32] as const)
        for (const badge of [false, true]) {
            const png = islandPng(size, badge);
            expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
            expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size]);
            let p = 8;
            const tags = [];
            while (p < png.length) {
                const len = png.readUInt32BE(p),
                    chunk = png.subarray(p + 4, p + 8 + len),
                    name = chunk.subarray(0, 4).toString();
                tags.push(name);
                let crc = -1;
                for (const byte of chunk) {
                    let v = (crc ^ byte) & 255;
                    for (let j = 0; j < 8; j++) v = (v >>> 1) ^ (v & 1 ? 0xedb88320 : 0);
                    crc = (crc >>> 8) ^ v;
                }
                expect(png.readUInt32BE(p + 8 + len)).toBe(~crc >>> 0);
                if (name === 'IDAT') {
                    const raw = inflateSync(chunk.subarray(4));
                    expect(raw.length).toBe(size * (1 + 4 * size));
                    expect(raw.includes(Buffer.from('d53c3cff', 'hex'))).toBe(badge);
                }
                p += len + 12;
            }
            expect(tags).toEqual(['IHDR', 'IDAT', 'IEND']);
        }
});
async function until(check: () => boolean) {
    const end = Date.now() + 6000;
    while (!check()) {
        if (Date.now() > end) throw Error('等候假供應者逾時');
        await new Promise(r => setTimeout(r, 15));
    }
}
test('假 Codex 已退出但漏了 close：清除未決呼叫，只有手動送出才開新程序', async () => {
    const root = scratch();
    vi.stubEnv('COOPLAND_DATA', root);
    const db = testStore(root),
        s = new Service(db, () => {}),
        p = s.project(root),
        t = s.thread(s.create(p, db.settings.islands[0].id));
    try {
        s.send(t.id, '[[fake:crash]]', t.options);
        const adapter = s.pool.get(s.key(t)) as import('../../src/main/providers/codex').Codex,
            wire = adapter.wire!;
        wire.child.removeAllListeners('close');
        await until(() => wire.child.exitCode === 9);
        expect(wire.dead).toBe(false);
        expect(s.active.has(t.id)).toBe(true);
        s.monitor.tick();
        expect(wire.dead).toBe(true);
        expect(wire.pending.size).toBe(0);
        expect(db.logs[t.id].find(e => e.kind === 'error')?.data.message).toBe(
            '供應者程序已結束，回合沒有收尾',
        );
        expect(s.active.size).toBe(0);
        s.send(t.id, '[[fake:plain]]', t.options);
        await until(() => !s.active.size);
        expect(adapter.wire).not.toBe(wire);
        expect(db.logs[t.id].filter(e => e.kind === 'turn.ended').map(e => e.data.status)).toEqual([
            'failed',
            'completed',
        ]);
    } finally {
        s.close();
    }
}, 10000);
test('同串重開後的第二個 RPC 批准仍可處理，不會誤准舊項目', async () => {
    const root = scratch();
    vi.stubEnv('COOPLAND_DATA', root);
    let s = new Service(testStore(root), () => {});
    const p = s.project(root),
        id = s.create(p, s.db.settings.islands[0].id);
    try {
        const ask = async () => {
            s.send(id, '[[fake:approval]]', s.thread(id).options);
            await until(() => !!s.active.get(id)?.approvals.size);
            return s.monitor.box.items.find(i => i.state === 'open' && i.kind === 'approval')!;
        };
        const a = await ask();
        s.close();
        s = new Service(testStore(root), () => {});
        const b = await ask();
        expect(a.key).not.toBe(b.key);
        expect(() => s.decide(id, a.request!, 'allow')).toThrow();
        s.decide(id, b.request!, 'allow');
        await until(() => !s.active.size);
        expect(
            s.monitor.box.items.filter(i => i.kind === 'approval').map(i => [i.state, i.closedBy]),
        ).toEqual([
            ['expired', 'auto'],
            ['closed', 'user'],
        ]);
        expect(s.monitor.notificationTitle(s.monitor.box.items.at(-1)!)).not.toContain('[[fake:approval]]');
    } finally {
        s.close();
    }
}, 10000);
test('複選及其他文字以題目原文送出，不混用不同題目的答案', async () => {
    const { collectAnswers } = await import('../../src/renderer/inbox');
    const q = (question: string) => ({ question, header: '測試', options: [], multiSelect: true });
    expect(
        collectAnswers(
            ['色彩', '說明', 'constructor'].map(q),
            { 色彩: ['Red', 'Blue'] },
            { 說明: '  其他答案  ' },
        ),
    ).toEqual({ 色彩: 'Red, Blue', 說明: '其他答案', constructor: '' });
});
test('假模式加速不會套用到正式模式，修改安靜門檻不會中止回合', () => {
    const { s, db, t, begin } = fixture();
    begin();
    const cfg = structuredClone(db.settings);
    cfg.islands[0].quietMinutes.high = 10;
    const adapter = s.pool.get(s.key(t));
    s.settings(cfg);
    expect(s.active.has(t.id)).toBe(true);
    expect(s.pool.get(s.key(t))).toBe(adapter);
    vi.stubEnv('COOPLAND_MINUTE_MS', '40');
    vi.stubEnv('COOPLAND_FAKE', '0');
    const offline = new Service(testStore(scratch()), () => {});
    expect(offline.monitor.minute).toBe(60000);
    offline.close();
    s.close();
});
for (const [provider, mode] of [
    ['codex', 'repeat'],
    ['claude', 'repeat'],
    ['claude', 'ask'],
])
    test(`假程序到收件匣：${provider} / ${mode}`, async () => {
        const root = scratch();
        vi.stubEnv('COOPLAND_DATA', root);
        const db = testStore(root),
            s = new Service(db, () => {}),
            p = s.project(root),
            island = db.settings.islands.find(i => i.provider === provider)!,
            thread = s.thread(s.create(p, island.id));
        try {
            s.send(thread.id, `[[fake:${mode}]]`, thread.options);
            const kind = mode === 'ask' ? 'question' : 'loop';
            await until(() => s.monitor.box.items.some(i => i.kind === kind));
            const item = s.monitor.box.items.find(i => i.kind === kind)!;
            if (mode === 'ask') {
                const input = s.active.get(thread.id)!.inputs.get(item.request!)!;
                s.answer(thread.id, item.request!, { [input.questions[0].question]: 'Red' });
                await until(() => !s.active.size);
                expect(
                    db.logs[thread.id]
                        .filter(e => e.kind === 'message.done' && e.data.role === 'assistant')
                        .at(-1)?.data.text,
                ).toBe('Red');
            } else {
                expect(item.detail).toBe('可能繞圈：npm test 同樣失敗 3 次');
                await s.stop(thread.id);
                await until(() => !s.active.size);
                expect(s.monitor.box.items.some(i => i.kind === 'done' || i.kind === 'failed')).toBe(false);
            }
            expect(item.state).toBe('closed');
            expect(item.closedBy).toBe(mode === 'ask' ? 'user' : 'auto');
        } finally {
            s.close();
        }
    }, 10000);

function testStore(root: string) {
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    return db;
}
