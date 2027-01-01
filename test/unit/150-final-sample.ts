import { defaults } from '../../src/main/store';
import { fresh, type Assignment, type ScopeRequest, type Task } from '../../src/shared/tasks';
import type { Event, Snapshot } from '../../src/shared/types';
import type { WorkItem } from '../../src/shared/work';
import type { Quota } from '../../src/shared/quota';

export const archive = 'out/coast-guide.zip';
export function sample(
    view = 'complete',
    language: Snapshot['settings']['language'] = 'zh-TW',
    now = Date.now(),
) {
    const settings = defaults(language);
    settings.onboarded = true;
    settings.mode = 'agent';
    const [codex, claude] = settings.islands;
    settings.islands = ['珊瑚島', '青松島', '雲嶼', '沙洲', '月灣', '霧島', '晨曦島'].map((name, i) => ({
        ...(i === 0 ? claude : codex),
        id: i === 0 ? 'claude' : i === 1 ? 'codex' : 'island' + i,
        name,
    }));
    const opt = { permission: 'ask' as const, effort: '', model: '' };
    const parent = {
        id: 'plan',
        role: 'coordinator' as const,
        task: 'board',
        island: 'claude',
        project: 'p',
        title: '海岸步道指南',
        options: opt,
    };
    const rows: Assignment[] = [];
    const logs: Record<string, Event[]> = {};
    const helpers = Array.from({ length: 100 }, (_, n) => 'out/work/helper-' + n + '.cjs');
    const thread = (id: string, at: number) => {
        const events: Event[] = [];
        logs[id] = events;
        return (kind: Event['kind'], data: Event['data']) =>
            events.push({
                seq: events.length + 1,
                kind,
                turnId: 'turn-' + id,
                at: at + 100 * events.length,
                threadId: id,
                data,
            });
    };
    const stopped = view !== 'round1';
    for (let n = 0; n < (stopped ? 59 : 1); n++) {
        const round = n < 57 ? Math.floor((n * 9) / 57) + 1 : 10;
        const key = n === 0 ? 'M' : n === 58 ? 'R7-JOIN' : 'W' + n;
        const id = 'a' + n,
            tid = 'worker' + n;
        const title =
            n === 0
                ? '測試前後對照程式'
                : n === 58
                  ? '整合海岸步道指南'
                  : n === 57
                    ? '核對步道說明'
                    : n === 9
                      ? '校對交通路線'
                      : '核對地圖 ' + n;
        const at = now - 9000000 + n * 130000;
        const deliverables =
            n === 58
                ? [
                      'out/notes.md',
                      'out/work/manifest.json',
                      archive,
                      'out/work/check.cjs',
                      'out/work/proof.txt',
                      'out/work/index.json',
                      'out/work/grid.csv',
                      'out/work/preview.png',
                  ]
                : n === 0
                  ? ['old/make-pre.cjs', 'old/make-post.cjs']
                  : ['proof/' + n + '.md'];
        const attempt = {
            id: 'attempt-' + id,
            n: 1,
            thread: tid,
            kind: 'dispatch' as const,
            startedAt: at,
            endedAt: at + 50000,
            turns: ['turn-' + tid],
            status: n === 9 ? ('stopped' as const) : ('completed' as const),
        };
        const a: Assignment = {
            ...fresh('codex', key),
            id,
            task: 'board',
            title,
            brief: title + '。',
            round,
            writeScope: n === 58 ? ['out/'] : n === 0 ? ['old/'] : deliverables,
            deliverables,
            attempts: [attempt],
        };
        if (n === 58) {
            a.dependsOn = ['W57'];
            if (view !== 'legacy') {
                a.finalProduct = archive;
                a.attempts[0].products = [
                    { turn: attempt.turns[0], path: archive, source: 'plan', version: 'product-id' },
                ];
            }
            if (view === 'review') {
                a.gate = 'review';
                a.attempts[0].reviewVersion = 'version-10';
            }
            if (view === 'invalid') a.attempts[0].status = 'missing';
            if (view === 'scope' || view === 'conflict' || view === 'permission') {
                a.attempts[0].status = 'running';
                delete a.attempts[0].endedAt;
                delete a.attempts[0].products;
            }
            if (view === 'blocked') {
                a.dependsOn.push('W9');
                a.attempts = [];
            }
        }
        if (n === 0) {
            a.attempts[0].scopeWrites = ['extra/checked.cjs'];
            a.warnings = ['已處理的路徑提醒'];
        }
        if (n === 56 && (view === 'plan' || view === 'draft')) {
            a.dependsOn = ['W9'];
            a.attempts = [];
        }
        rows.push(a);
        if (!a.attempts.length) continue;
        const add = thread(tid, at);
        add('turn.started', {});
        if (n === 58) {
            add('tool.started', {
                id: 'helpers',
                type: 'fileChange',
                relativePaths: helpers,
                fullPaths: helpers.map(p => 'X:/coast/' + p),
                title: '準備輔助檔',
            });
            add('tool.done', {
                id: 'helpers',
                type: 'fileChange',
                relativePaths: helpers,
                fullPaths: helpers.map(p => 'X:/coast/' + p),
                status: 'completed',
            });
            if (view === 'permission') {
                add('approval.requested', {
                    id: 'current',
                    title: '更新步道入口標示',
                    reason: '會覆寫發行資料夾內的舊版地圖。',
                    preview: {
                        files: [
                            {
                                path: 'out/maps/entry.csv',
                                kind: 'update',
                                lines: [
                                    { t: '-', s: '北口' },
                                    { t: '+', s: '北側入口' },
                                ],
                            },
                        ],
                    },
                });
                continue;
            }
        }
        add('message.done', {
            id: 'reply',
            role: 'assistant',
            text:
                n === 0
                    ? '已完成 make-pre.cjs 對照，範圍異動已處理。'
                    : n === 58
                      ? '整合完成。檢核資料見 out/work/manifest.json。'
                      : '完成核對。',
        });
        if (a.attempts[0].endedAt) add('turn.ended', { status: n === 9 ? 'interrupted' : 'completed' });
    }
    const request = (n: number, id: string, state: ScopeRequest['state']): ScopeRequest => ({
        id,
        assignment: rows[n].id,
        attempt: rows[n].attempts[0].id,
        thread: 'worker' + n,
        turn: 'turn-worker' + n,
        revision: 18,
        binding: 'fixture',
        paths: [n ? 'map/labels.csv' : 'extra/checked.cjs'],
        reason: n ? '更新步道地圖的地名標示。' : '校對舊樣本。',
        createdAt: now - 10000,
        expiresAt: now + 600000,
        state,
        conflicts: view === 'conflict' && n ? ['W57'] : [],
        owners: [],
    });
    const scopeRequests = (['used', 'expired', 'revoked', 'rejected'] as const).map((state, i) =>
        request(0, 'closed-' + i, state),
    );
    if (view === 'scope' || view === 'conflict') scopeRequests.push(request(58, 'scope-new', 'pending'));
    const task: Task = {
        id: 'board',
        project: 'p',
        title: parent.title,
        goal: '將步道路線和交通指南整合為可分享的離線包。',
        phase: 'active',
        createdAt: now - 10000000,
        approvedAt: now - 9100000,
        planRevision: 18,
        coordinator: { thread: 'plan', island: 'claude', options: opt, afterSeq: 0 },
        scopeRequests,
        maxParallel: 4,
        autoDispatch: true,
        reportToCoordinator: true,
        assignments: rows,
    };
    const next = ['核對步道地名', '檢查無障礙路線', '確認公車時刻', '修正步道說明', '整合新版指南'].map(
        (title, i) => ({
            ...fresh('codex', 'T' + i),
            title,
            brief: title + '，完成後核對輸出。',
            writeScope: ['current/' + i + '/'],
            deliverables: ['current/' + i + '/result'],
            requires: ['command', 'isolatedData'],
            dependsOn: i === 4 ? ['T0', 'T1', 'T2', 'T3'] : [],
            ...(i === 4 ? { finalProduct: 'current/4/result' } : {}),
        }),
    );
    if (view === 'plan' || view === 'draft') task.roundDraft = [...rows, ...next];
    const turn = thread('plan', now - 26000);
    turn('turn.started', {});
    turn('message.done', { id: 'question', role: 'user', text: '這一輪的指南可以驗收了嗎？' });
    turn('reasoning.delta', { count: 5 });
    turn('tool.started', { id: 'verify', title: '檢查路線', type: 'command', command: 'node verify.cjs' });
    turn('tool.done', {
        id: 'verify',
        type: 'command',
        status: view === 'failure' ? 'failed' : 'completed',
        output: 'sample check',
        exitCode: view === 'failure' ? 1 : 0,
    });
    const work: WorkItem = {
        id: 'route-proof',
        origin: 'background',
        turnId: 'turn-plan',
        type: 'command',
        background: true,
        title: '核對路線圖例',
        command: 'node route-proof.cjs',
        status: 'running',
        startedAt: now - 72000,
    };
    const linked: WorkItem = {
        id: 'guide-job',
        origin: 'linked',
        turnId: 'turn-plan',
        type: 'subagent',
        island: 'codex',
        worker: 'child',
        title: '核對無障礙步道',
        status: 'completed',
        background: true,
        startedAt: now - 52000,
        endedAt: now - 35000,
    };
    const child = {
        id: 'child',
        project: 'p',
        title: linked.title,
        island: 'codex',
        options: opt,
        delegatedFrom: { thread: 'plan', turn: 'turn-plan', depth: 1 },
        workerAccess: 'ask',
    };
    if (view === 'work') {
        turn('work.updated', linked);
        turn('work.updated', work);
        const write = thread('child', now - 52000);
        write('turn.started', {});
        write('message.done', { role: 'assistant', text: '已確認北側坡道可通行。' });
        write('turn.ended', { status: 'completed' });
    }
    turn('message.done', {
        id: 'reply',
        role: 'assistant',
        text:
            view === 'plan'
                ? '下一輪五項工作已備妥，請確認執行條件。'
                : view === 'work'
                  ? '正在核對圖例。'
                  : view === 'scope' || view === 'conflict'
                    ? '地圖標示需要調整。'
                    : view === 'invalid'
                      ? '需要重新整理離線包。'
                      : '路線與交通說明已核對。',
    });
    turn('turn.ended', { status: 'completed' });
    if (view === 'report') {
        task.reportTurn = 'report-10';
        for (const [kind, data] of [
            ['turn.started', {}],
            ['message.done', { role: 'user', id: 'machine', text: 'R7-JOIN · out/work/manifest.json · 8' }],
            [
                'message.done',
                { role: 'assistant', id: 'receipt', text: 'M · old/make-pre.cjs · 100 個輔助檔' },
            ],
            ['turn.ended', { status: 'completed' }],
        ] as const)
            logs.plan.push({
                kind,
                data,
                seq: logs.plan.length + 1,
                threadId: 'plan',
                turnId: task.reportTurn,
                at: now - 4000 + logs.plan.length,
            });
    }
    if (view === 'thinking' || view === 'calling') {
        logs.plan.splice(2);
        if (view === 'calling') turn('tool.started', { id: 'labels', title: '核對圖例', type: 'command' });
        turn('activity', {
            labelMsg: { code: view === 'thinking' ? 'activity.thinking' : 'activity.runningTests' },
        });
    }
    const window = (id: string, label: string, usedPct: number, ms: number) => ({
        id,
        label,
        labelMsg: { code: id === 'seven_day' ? 'quota.weekly' : 'quota.5Hours' },
        usedPct,
        resetsAt: now + ms,
    });
    const read = (island: string, usedPct: number): Quota => ({
        provider: 'codex',
        island,
        source: 'codex-read',
        observedAt: now - 5000,
        windows: [window('primary', '5 小時', usedPct, 7200000)],
        allowed: null,
    });
    const quota: Record<string, Quota> = {
        claude: {
            ...read('claude', 42),
            provider: 'claude',
            source: 'claude-event',
            windows: [
                window('five_hour', '5 小時', 42, 7200000),
                window('seven_day', '7 天', 72.5, 252000000),
            ],
        },
        codex: read('codex', 100),
        island2: read('island2', 0),
        island3: read('island3', 61),
        island4: { ...read('island4', 9), error: 'offline' },
        island6: { ...read('island6', 19), error: 'auth' },
    };
    const other = rows.flatMap(a =>
        a.attempts.map(r => ({
            id: r.thread,
            title: a.title,
            task: task.id,
            assignment: a.id,
            project: 'p',
            island: a.island,
            options: opt,
        })),
    );
    const models = Object.fromEntries(
        settings.islands.map(i => [
            i.id,
            [{ model: 'atlas', name: 'Atlas', default: true, efforts: ['low', 'high'] }],
        ]),
    );
    const inbox: Snapshot['inbox'] = [];
    if (['inbox', 'scope', 'permission'].includes(view)) {
        const base = { title: task.title, state: 'open' as const, task: task.id, at: now - 600000 };
        inbox.push(
            { ...base, id: 'ended', key: 'taskDone:old', kind: 'taskDone', detail: '先前的核對工作已完成。' },
            {
                ...base,
                id: 'interrupted',
                key: 'interrupted:attempt-a9',
                kind: 'interrupted',
                detail: '舊版交通路線曾中斷。',
                assignment: 'a9',
                attempt: 'attempt-a9',
            },
            {
                ...base,
                id: 'past',
                key: 'approval:worker0:old',
                state: 'closed',
                kind: 'approval',
                thread: 'worker0',
                turn: 'turn-worker0',
                request: 'old',
                detail: '舊版校對已處理。',
                closedBy: 'auto',
                closedAt: now - 550000,
            },
        );
        if (view === 'scope')
            inbox.push({
                ...base,
                id: 'scope',
                key: 'scope:scope-new',
                kind: 'review',
                at: now - 10000,
                assignment: 'a58',
                attempt: 'attempt-a58',
                detail: '更新步道地圖的地名標示。',
            });
        if (view === 'permission')
            inbox.push({
                ...base,
                id: 'permit',
                key: 'approval:worker58:current',
                kind: 'approval',
                at: now - 10000,
                thread: 'worker58',
                turn: 'turn-worker58',
                request: 'current',
                detail: '更新步道入口標示',
            });
    }
    return {
        settings,
        minuteMs: 60000,
        logs,
        models,
        quota,
        waits: {},
        inbox,
        loginBlocked: ['island6'],
        busyThreads: ['scope', 'conflict', 'permission'].includes(view)
            ? ['worker58']
            : ['thinking', 'calling'].includes(view)
              ? ['plan']
              : [],
        work: view === 'work' ? { plan: [linked, work] } : {},
        environments: { board: view === 'draft' ? { isolatedData: 'available', command: 'available' } : {} },
        state: {
            projects: [{ id: 'p', name: '海岸指南', path: 'X:/coast' }],
            threads: [parent, ...other, ...(view === 'work' ? [child] : [])],
            tasks: [task],
        },
    } as unknown as Snapshot;
}
