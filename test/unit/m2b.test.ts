import { expect, test } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { axisTicks, Timeline } from '../../src/renderer/timeline';
import { cumulative, overview, assignmentUsage, tokenSum } from '../../src/renderer/ledger';
import { TaskPage, UsageDetails, UsageLines } from '../../src/renderer/task-page';
import { fresh, type Task } from '../../src/shared/tasks';
import { checkpointDefaults } from '../../src/shared/checkpoints';
import { quietDefaults, notifyDefaults } from '../../src/shared/types';
import type { Event, Snapshot, Thread } from '../../src/shared/types';

const from = +new Date(2026, 0, 2, 11, 22, 18, 210);
test.each([
    [2, 1],
    [90, 15],
    [1200, 300],
    [10800, 1800],
])('時間跨度 %i 秒：刻度對齊且不重複', (span, interval) => {
    const ticks = axisTicks(from, from + span * 1000);
    expect(ticks.length).toBeGreaterThan(1);
    expect(ticks.length).toBeLessThanOrEqual(6);
    expect(new Set(ticks.map(t => t.label)).size).toBe(ticks.length);
    ticks.forEach(({ at, label }, i) => {
        expect(at).toBeGreaterThanOrEqual(from);
        expect(at).toBeLessThanOrEqual(from + span * 1000);
        const d = new Date(at);
        expect((d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) % interval).toBe(0);
        expect(d.getMilliseconds()).toBe(0);
        expect(label).toMatch(interval >= 60 ? /^\d\d:\d\d$/ : /^\d\d:\d\d:\d\d$/);
        if (i) expect(at - ticks[i - 1].at).toBe(interval * 1000);
    });
});

function fixture() {
    const options = { effort: 'low', model: '', permission: 'ask' as const };
    const a = {
        ...fresh('isle', 'A'),
        title: '整理規格並核對所有交付檔案',
        id: 'a',
        task: 't',
        attempts: [
            {
                id: 'r',
                n: 1,
                kind: 'dispatch' as const,
                thread: 'work',
                startedAt: from,
                turns: ['w'],
                status: 'running' as const,
            },
        ],
    };
    const t: Task = {
        id: 't',
        title: '規格',
        goal: '交付',
        project: 'p',
        createdAt: from,
        phase: 'active',
        maxParallel: 3,
        reportToCoordinator: true,
        autoDispatch: true,
        coordinator: { island: 'isle', thread: 'plan', options },
        assignments: [a],
    };
    const threads: Thread[] = [
        { id: 'work', project: 'p', island: 'isle', title: '分工', task: 't', options },
        { id: 'plan', project: 'p', island: 'isle', title: '協調', task: 't', role: 'coordinator', options },
    ];
    const usage = (threadId: string, turnId: string, seq: number, data: Event['data']): Event => ({
        kind: 'usage',
        threadId,
        turnId,
        seq,
        at: from + seq * 1000,
        data,
    });
    const s: Snapshot = {
        inbox: [],
        waits: {},
        minuteMs: 60000,
        state: { tasks: [t], threads, projects: [{ id: 'p', name: '專案', path: 'X:/project' }] },
        models: {},
        settings: {
            onboarded: true,
            mode: 'agent',
            float: { enabled: false, when: 'hidden' },
            islandView: { scale: 2 },
            language: 'zh-TW',
            checkpoints: checkpointDefaults,
            loopRepeats: 3,
            notify: notifyDefaults,
            rawDays: 7,
            islands: [
                {
                    id: 'isle',
                    provider: 'claude',
                    name: 'Claude 島',
                    args: [],
                    home: '',
                    exe: '',
                    model: '',
                    effort: 'low',
                    quietMinutes: quietDefaults,
                    idleMinutes: 15,
                },
            ],
        },
        logs: {
            work: [
                usage('work', 'old', 1, { unreported: true }),
                usage('work', 'w', 2, {
                    input: 10,
                    cacheRead: 20,
                    cacheWrite: 30,
                    output: 4,
                    reasoning: 5,
                    costUsd: 0.0951,
                }),
                usage('work', 'w', 3, {
                    input: 10,
                    cacheRead: 20,
                    cacheWrite: 30,
                    output: 6,
                    reasoning: 5,
                    estimated: true,
                }),
                {
                    kind: 'context',
                    threadId: 'work',
                    turnId: 'w',
                    at: from + 3000,
                    seq: 4,
                    data: { used: 63277, size: 258400 },
                },
            ],
            plan: [
                usage('plan', 'c', 1, { input: 100, estimated: true }),
                usage('plan', 'c', 2, { input: 2, output: 5, costUsd: 0.25 }),
                usage('plan', 'c', 3, { input: 2, output: 5, costUsd: 0.25 }),
            ],
        },
    };
    return { s, t, a };
}

test('圖例與階梯終點逐列對帳，協調者不混入所屬島', () => {
    const { s, t } = fixture();
    const { series, steps } = cumulative(t, s),
        rows = overview(t, s);
    expect(series.map(g => [g.name, g.total])).toEqual([
        ['Claude 島', 69],
        ['協調者', 7],
    ]);
    expect(series.map(g => g.total)).toEqual(rows.slice(0, -1).map(r => tokenSum(r.counts)));
    expect(series.map(g => steps.at(-1)!.values.get(g.id))).toEqual([69, 7]);
    const html = renderToStaticMarkup(createElement(Timeline, { s, t, now: from + 5000, open: () => {} }));
    expect(html).toContain('var(--coordinator-series)');
    expect(html).toContain('協調者 · 7');
    expect(html).toContain('Claude 島 · 69');
    expect(html).toContain('<title>A 整理規格並核對所有交付檔案</title>A 整理規格並核對所…');
});
test('兩行摘要與詳情取同一份數字，不把費用或上下文算成 token', () => {
    const { s, a } = fixture(),
        usage = assignmentUsage(a, s);
    const lines = renderToStaticMarkup(createElement(UsageLines, { usage, now: from + 5000 }));
    expect(lines).toContain('本回合 ≈71 · 累計 69 token · 6 輸出／分');
    expect(lines).toContain('US$ 0.10（CLI 回報） · 上下文 63,277／258,400 · 不含 1 個未回報回合');
    expect(lines.match(/<small>/g)).toHaveLength(2);
    const table = renderToStaticMarkup(createElement(UsageDetails, { usage }));
    expect(table).toContain(
        '<th scope="row">本回合</th><td>≈10</td><td>≈20</td><td>≈30</td><td>≈6</td><td>≈5</td><td>—</td>',
    );
    expect(table).toContain(
        '<th scope="row">分工累計</th><td>10</td><td>20</td><td>30</td><td>4</td><td>5</td><td>0.10</td>',
    );
    expect(tokenSum({ output: 0 })).toBe(0);
    expect(tokenSum({ costUsd: 0 })).toBeUndefined();
    const empty = renderToStaticMarkup(
        createElement(UsageLines, { usage: assignmentUsage({ ...a, attempts: [] }, s), now: from }),
    );
    expect(empty.match(/<small>/g)).toHaveLength(1);
    expect(empty).toContain('本回合 — · 累計 — token');
});
test('草案依派工順序排列，路徑輸入仍逐行可編輯', () => {
    const { t, s, a } = fixture();
    const draft: Task = {
        ...t,
        phase: 'draft',
        assignments: [],
        draft: { assignments: [{ ...a, writeScope: ['docs/', 'src/'] }] },
    };
    const html = renderToStaticMarkup(
        createElement(TaskPage, {
            t: draft,
            s,
            open: () => {},
            act: async () => {},
            now: from,
            answer: () => {},
            leave: () => {},
        }),
    );
    const fields = html.split('<fieldset')[1].split('</fieldset>')[0];
    const order = [
        '代號',
        '標題',
        '島<select',
        'aria-label="模型"',
        '推理強度',
        'aria-label="推理強度"',
        '權限',
        '驗收方式',
        '任務書',
        '寫入區（一行一項）',
        '交付物（一行一項）',
        'class="draft-deps">依賴',
    ];
    let i = -1;
    for (const label of order) {
        const next = fields.indexOf(label);
        expect(next).toBeGreaterThan(i);
        i = next;
    }
    expect(fields).toContain('docs/\nsrc/');
});
