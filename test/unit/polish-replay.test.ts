import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { defaults } from '../../src/main/store';
import { Normalizer } from '../../src/main/providers/normalize';
import { AcpTurn } from '../../src/main/providers/acp-turn';
import { Activity } from '../../src/shared/activity';
import { fields } from '../../src/shared/i18n';
import { appendLog, floatSnapshot } from '../../src/shared/log-memory';
import { ledger } from '../../src/shared/ledger';
import { history } from '../../src/shared/history';
import { threadWatch } from '../../src/shared/watch';
import { view } from '../../src/renderer/view';
import { apply } from '../../src/renderer/snapshot';
import { projectScene } from '../../src/renderer/islands/model';
import { summary } from '../../src/main/relay';
import { replies } from '../../src/main/task-engine';
import type { Event, Snapshot, Thread } from '../../src/shared/types';
const folder = 'test/fixtures/cli-samples';
function replay(file: string) {
    const logs: Snapshot['logs'] = {},
        acp = new Map<string, AcpTurn>(),
        requests = new Map<number, AcpTurn>();
    let n: Normalizer | undefined,
        manual = false,
        turn = 0;
    const start = (id: string) => {
        const tid = String(++turn),
            rows = (logs[id] ??= []),
            activity = new Activity();
        let last = '';
        const emit = (kind: Event['kind'], data: Event['data']) =>
            rows.push({
                seq: rows.length + 1,
                at: 1700000000000 + rows.length * 100,
                threadId: id,
                turnId: tid,
                kind,
                data,
            });
        const norm = new Normalizer((kind, data) => {
            if (kind !== 'activity') emit(kind, data);
            const label = activity.apply(kind, data),
                sig = JSON.stringify(label);
            if (sig !== last) {
                emit('activity', fields('label', label));
                last = sig;
            }
        }, 'island');
        norm.previousContext(ledger(rows).context);
        if (manual && n?.lastTotal) norm.baseline = n.lastTotal;
        norm.start(manual ? '/compact' : 'fixture');
        return norm;
    };
    for (const line of fs.readFileSync(path.join(folder, file), 'utf8').trim().split(/\r?\n/)) {
        const { dir, msg: m } = JSON.parse(line);
        if (dir === 'out') {
            if (m.method === 'session/prompt') {
                const id = m.params.sessionId,
                    a = new AcpTurn(start(id));
                acp.set(id, a);
                requests.set(m.id, a);
            } else if (
                m.method === 'turn/start' ||
                m.method === 'thread/compact/start' ||
                m.type === 'user'
            ) {
                manual = m.method === 'thread/compact/start';
                n = start('local');
            }
            continue;
        }
        if (dir !== 'in') continue;
        if (m.method === 'session/update') acp.get(m.params.sessionId)?.update(m.params.update);
        if (m.result?.stopReason) requests.get(m.id)?.finish(m.result);
        if (n) {
            if (file.startsWith('codex')) n.codex(m, manual);
            else n.claude(m);
        }
    }
    return logs;
}
function verify(logs: Snapshot['logs']) {
    const settings = defaults('en'),
        island = settings.islands[0];
    const threads: Thread[] = Object.keys(logs).map(id => ({
        id,
        project: 'project',
        title: 'fixture',
        island: island.id,
        options: { model: '', effort: 'high', permission: 'ask' },
    }));
    const full: Snapshot = {
        settings,
        state: { projects: [], threads, tasks: [] },
        logs,
        models: {},
        minuteMs: 60000,
        waits: {},
        inbox: [],
    };
    let small = { ...full, logs: {} as Snapshot['logs'] };
    for (const rows of Object.values(logs)) for (const e of rows) small = apply(small, { event: e });
    expect(history(small)).toEqual(history(full));
    for (const t of threads) {
        const a = logs[t.id],
            b = small.logs[t.id],
            end = a.at(-1)!.at;
        const replay: Event[] = [];
        for (const e of a) appendLog(replay, e);
        expect(replay).toEqual(b);
        expect(view(b, end)).toEqual(view(a, end));
        expect(ledger(b)).toEqual(ledger(a));
        expect(threadWatch(small, t, end)).toEqual(threadWatch(full, t, end));
        expect(b.filter(e => e.kind === 'activity')).toEqual(a.filter(e => e.kind === 'activity'));
        expect(summary(t, 'fixture', b, [], [], '')).toBe(summary(t, 'fixture', a, [], [], ''));
        expect(replies(b)).toEqual(replies(a));
    }
    const at = 1700000080000,
        project = (s: Snapshot) => {
            const { actors, next } = projectScene(s, at, 0);
            return { next, actors: actors.map(({ cards, ...displayed }) => displayed) };
        };
    expect(project(floatSnapshot(small))).toEqual(project(full));
    return [logs, small.logs].map(l => Object.values(l).reduce((n, r) => n + r.length, 0)).join(' -> ');
}
for (const file of fs.readdirSync(folder).filter(f => f.endsWith('.jsonl')))
    test('compact ' + file, () => console.log(file, verify(replay(file))));
test('legacy normalized logs', () => {
    const logs: Snapshot['logs'] = {};
    for (const f of fs.readdirSync('test/fixtures/legacy-m5/threads')) {
        const rows = fs
            .readFileSync('test/fixtures/legacy-m5/threads/' + f, 'utf8')
            .trim()
            .split('\n')
            .filter(Boolean)
            .map(l => JSON.parse(l));
        if (rows.length) logs[rows[0].threadId] = rows;
    }
    console.log('legacy-m5', verify(logs));
});
test('unfinished and interleaved messages retain order, heartbeat, partial output and reasoning', () => {
    const rows: Event[] = [];
    const add = (kind: Event['kind'], data: Event['data'], at: number) =>
        rows.push({ kind, data, at, threadId: 'T', turnId: 'U', seq: rows.length + 1 });
    add('turn.started', {}, 0);
    add('message.delta', { id: 'A', role: 'assistant', text: 'a' }, 50000);
    add('reasoning.delta', { count: 2 }, 60000);
    add('message.delta', { id: 'B', role: 'assistant', text: 'partial' }, 62000);
    add('message.delta', { id: 'A', role: 'assistant', text: 'b' }, 75000);
    add('message.done', { id: 'A', role: 'assistant', text: 'ab' }, 110000);
    add('tool.started', { id: 'c', type: 'command' }, 111000);
    add('tool.output', { id: 'c', text: 'log' }, 112000);
    add('tool.done', { id: 'c', output: 'log' }, 113000);
    expect(verify({ T: rows })).toBe('9 -> 6');
});
