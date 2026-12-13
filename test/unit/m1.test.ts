import { tempDir } from '../fixtures/temp-dir';
import { say } from '../../src/shared/i18n';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test, expect } from 'vitest';
import { AcpTurn } from '../../src/main/providers/acp-turn';
import { Normalizer, codexCounts, mergeRate, codexRate } from '../../src/main/providers/normalize';
import { Activity } from '../../src/shared/activity';
import { ledger } from '../../src/shared/ledger';
import { estimate, zero, type Event } from '../../src/shared/types';
import { view } from '../../src/renderer/view';
import { Store, defaults, uuid, atomic, validSettings, validOptions } from '../../src/main/store';
const dir = 'test/fixtures/cli-samples';
const fixture = (name: string) =>
    fs
        .readFileSync(path.join(dir, name), 'utf8')
        .trim()
        .split(/\r?\n/)
        .map(s => JSON.parse(s));
for (const file of fs.readdirSync(dir)) {
    test('逐行重播 ' + file, () => {
        const codex = file.startsWith('codex'),
            items = fixture(file);
        if (file === 'codex-mcp-elicitation.jsonl') {
            // A single tool exchange, not a complete turn. The fake tests replay the corrected response.
            const [start, request, response, end] = items.map(row => row.msg);
            expect(start.params.item.type).toBe('mcpToolCall');
            expect(request).toMatchObject({
                id: 0,
                method: 'mcpServer/elicitation/request',
                params: {
                    turnId: start.params.turnId,
                    serverName: 'coopland',
                    _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: start.params.item.tool },
                },
            });
            expect(response).toMatchObject({ id: request.id, error: { code: -32601 } });
            expect(end.params.item).toMatchObject({ id: start.params.item.id, status: 'failed' });
            return;
        }
        if (/^(agy|dsh)-acp-/.test(file)) {
            const live = new Map<string, AcpTurn>(),
                requests = new Map<number, string>();
            let finished = 0;
            for (const { dir, msg: m } of items) {
                if (dir === 'out' && m.method === 'session/prompt') {
                    const sid = m.params.sessionId,
                        n = new Normalizer(() => {}, 'acp');
                    n.start('測試');
                    live.set(sid, new AcpTurn(n));
                    requests.set(m.id, sid);
                }
                if (dir !== 'in') continue;
                if (m.method === 'session/update') live.get(m.params.sessionId)?.update(m.params.update);
                if (m.error && requests.has(m.id)) {
                    expect(m.error.message).toContain('no API key for provider route');
                    live.delete(requests.get(m.id)!);
                    finished++;
                }
                if (m.result?.stopReason) {
                    const sid = requests.get(m.id)!,
                        turn = live.get(sid)!;
                    turn.finish(m.result);
                    expect(turn.n.ended).toBe(true);
                    if (m.result.usage) expect(turn.n.counts.input).toBe(m.result.usage.inputTokens);
                    else expect(turn.n.official).toBe(false);
                    live.delete(sid);
                    finished++;
                }
            }
            expect(finished).toBeGreaterThan(0);
            expect(live.size).toBe(0);
            return;
        }
        let n: Normalizer | undefined,
            cost = 0,
            previous = zero(),
            turn = 0;
        const events: Event[] = [];
        let mainThread = '',
            manual = false;
        for (const { dir, msg: m } of items) {
            if (m.method === 'turn/start') mainThread = m.params.threadId;
            // This test isolates a single main Normalizer; cross-thread routing is replayed in visible-work.test.
            if (codex && m.params?.threadId && mainThread && m.params.threadId !== mainThread) continue;
            if (
                (dir === 'out' &&
                    (m.method === 'turn/start' ||
                        m.method === 'thread/compact/start' ||
                        (m.type === 'user' && (!n || n.ended)))) ||
                (dir === 'in' && m.type === 'system' && m.subtype === 'init' && n?.ended)
            ) {
                turn++;
                manual = m.method === 'thread/compact/start';
                n = new Normalizer(
                    (kind, data) =>
                        events.push({
                            seq: events.length + 1,
                            threadId: 'local',
                            turnId: String(turn),
                            at: events.length,
                            kind,
                            data,
                        }),
                    'island',
                    previous,
                    cost,
                );
                n.previousContext(ledger(events).context);
                n.start(manual ? '/compact' : '測試');
            }
            if (!n || dir !== 'in') continue;
            if (codex) n.codex(m, manual);
            else n.claude(m);
            if (m.method === 'turn/completed' || m.type === 'result') {
                const batch = events.filter(e => e.turnId === String(turn));
                expect(batch[0].kind).toBe('turn.started');
                expect(batch.at(-1)?.kind).toBe('turn.ended');
                expect(batch.at(-1)?.data.status).toBe(
                    file.includes('interrupt') ? 'interrupted' : 'completed',
                );
                const u = batch.at(-2)!;
                expect(u.kind).toBe('usage');
                expect(u.data.scope).toBe('final');
                if (manual) {
                    // The fixture repeats the first turn's lifetime total. The context is not a new charge.
                    expect(u.data.unreported).toBe(true);
                    expect(n.lastTotal).toEqual(previous);
                    expect(batch.find(e => e.kind === 'compaction')?.data).toEqual({
                        trigger: 'manual',
                        before: 14372,
                        after: 17500,
                    });
                } else if (codex) {
                    const total = items
                        .filter(
                            x =>
                                x.msg.method === 'thread/tokenUsage/updated' &&
                                x.msg.params.threadId === mainThread,
                        )
                        .at(-1)?.msg.params.tokenUsage.total;
                    if (total) {
                        expect(u.data).toMatchObject(codexCounts(total));
                        expect(Object.keys(zero()).reduce((s, k) => s + u.data[k], 0)).toBe(
                            total.totalTokens,
                        );
                        previous = codexCounts(total);
                    }
                } else {
                    if (m.terminal_reason === 'aborted_streaming') {
                        expect(m.usage.cache_read_input_tokens).toBe(0);
                        const start = items.find(x => x.msg.event?.type === 'message_start').msg.event.message
                            .usage;
                        expect(u.data).toMatchObject({
                            estimated: true,
                            cacheRead: start.cache_read_input_tokens,
                        });
                        if (file === 'claude-app-interrupt-late.jsonl') {
                            const text = batch
                                .filter(e => e.kind === 'message.delta')
                                .map(e => e.data.text)
                                .join('');
                            expect(u.data.output).toBe(start.output_tokens + estimate(text));
                            expect(view(batch).total.output).toBe(start.output_tokens);
                        }
                    } else
                        expect(u.data).toMatchObject({
                            input: m.usage.input_tokens || 0,
                            cacheRead: m.usage.cache_read_input_tokens || 0,
                            cacheWrite: m.usage.cache_creation_input_tokens || 0,
                            output:
                                (m.usage.output_tokens || 0) -
                                (m.usage.output_tokens_details?.thinking_tokens || 0),
                            estimated: false,
                        });
                    expect(u.data.costUsd).toBeCloseTo(m.total_cost_usd - cost, 9);
                    cost = m.total_cost_usd;
                }
                // Only the main reply streams. A child can finish before the first main delta.
                const main = batch.filter(e => !e.data.parent);
                const ds = main.findIndex(e => e.kind === 'message.delta'),
                    done = main.findIndex(e => e.kind === 'message.done' && e.data.role === 'assistant');
                if (done >= 0 && ds >= 0) expect(ds).toBeLessThan(done);
                const tool = batch.findIndex(e => e.kind === 'tool.started');
                if (tool >= 0 && file !== 'codex-appserver-bgleave.jsonl')
                    expect(batch.findIndex(e => e.kind === 'tool.done')).toBeGreaterThan(tool);
            }
        }
        expect(turn).toBe(
            file === 'claude-get-usage.jsonl'
                ? 0
                : [
                        'claude-stream-plain.jsonl',
                        'claude-stream-compact.jsonl',
                        'codex-appserver-compact.jsonl',
                        'claude-stream-bgagent.jsonl',
                        'claude-stream-background.jsonl',
                    ].includes(file)
                  ? 2
                  : 1,
        );
    });
}
test('批准優先於工具，結束清除所有活動', () => {
    const a = new Activity();
    expect(say('zh-TW', a.signal)).toBe('待命');
    expect(say('zh-TW', a.apply('turn.started', {}))).toBe('等待回應');
    expect(say('zh-TW', a.apply('activity', { label: '正在啟動 Codex' }))).toBe('正在啟動 Codex');
    expect(say('zh-TW', a.apply('rateLimit', {}))).toBe('正在啟動 Codex');
    expect(say('zh-TW', a.apply('activity', { label: '等待回應' }))).toBe('等待回應');
    expect(say('zh-TW', a.apply('reasoning.delta', {}))).toBe('思考中');
    expect(say('zh-TW', a.apply('message.delta', {}))).toBe('正在回覆');
    expect(say('zh-TW', a.apply('tool.started', { id: 't', type: 'command', target: 'npm test' }))).toBe(
        '正在跑測試',
    );
    expect(say('zh-TW', a.apply('approval.requested', { id: 'p', title: 'npm test' }))).toBe(
        '等你批准：npm test',
    );
    expect(say('zh-TW', a.apply('approval.resolved', { id: 'p' }))).toBe('正在跑測試');
    expect(say('zh-TW', a.apply('turn.ended', { status: 'interrupted' }))).toBe('已停止');
});
test('部分額度不清空既有視窗與重設時間', () => {
    const r = mergeRate(
        {
            primary: { usedPercent: 3, resetsAt: 30, windowDurationMins: 300 },
            secondary: { usedPercent: 10 },
        },
        { primary: { usedPercent: 5, resetsAt: null }, secondary: null },
    );
    expect(codexRate('i', r).windows).toEqual([
        { name: '300', usedPct: 5, resetsAt: 30 },
        { name: 'secondary', usedPct: 10, resetsAt: undefined },
    ]);
});
test('估算在正式快照到達時被取代；接續不重複計入歷史', () => {
    expect(estimate('測試abcd')).toBe(3);
    const logs: Event[] = [];
    const n = new Normalizer(
        (kind, data) => logs.push({ seq: logs.length + 1, kind, data, at: 1000, threadId: 't', turnId: 'b' }),
        'i',
        { ...zero(), input: 80 },
    );
    n.start('hello');
    n.delta('a', 'abcdefgh');
    expect(logs.at(-1)?.data.output).toBe(2);
    const u = {
        totalTokens: 110,
        inputTokens: 100,
        cachedInputTokens: 10,
        cacheWriteInputTokens: 0,
        outputTokens: 10,
        reasoningOutputTokens: 2,
    };
    for (let j = 0; j < 2; j++)
        n.codex({ method: 'thread/tokenUsage/updated', params: { tokenUsage: { total: u } } });
    n.end('completed');
    const v = view(logs, 1000);
    expect(v.total).toEqual({ input: 10, cacheRead: 10, cacheWrite: 0, output: 8, reasoning: 2 });
    expect(v.rate).toBe(8);
    expect(view(logs, 62000).rate).toBe(0);
});
test('原子取代與重新開啟，中斷只標記一次', () => {
    const base = path.resolve('.cache/test');
    fs.mkdirSync(base, { recursive: true });
    const root = tempDir(path.join(base, 'm1-'));
    const s = new Store(root);
    const f = path.join(root, 'atomic.json');
    atomic(f, { n: 1 });
    atomic(f, { n: 2 });
    expect(JSON.parse(fs.readFileSync(f, 'utf8'))).toEqual({ n: 2 });
    expect(fs.readdirSync(root).some(n => n.endsWith('.tmp'))).toBe(false);
    const key = uuid();
    s.state.threads.push({
        id: key,
        project: uuid(),
        island: s.settings.islands[0].id,
        title: '測試',
        options: { permission: 'read', model: '', effort: '' },
    });
    s.save();
    s.add(key, 'turn', 'turn.started', {});
    fs.appendFileSync(s.file('threads', key), '{');
    expect(new Store(root).logs[key].at(-1)?.data.label).toBe('中斷（App 關閉）');
    const recovered = new Store(root).logs[key];
    expect(recovered.filter(e => e.kind === 'turn.ended')).toHaveLength(1);
    expect(view(recovered)).toMatchObject({ current: { unreported: true }, unreportedTurns: 1 });
});
test('設定拒絕不合法路徑、時間、權限與重複島', () => {
    const s = defaults();
    expect(s.islands.find(i => i.provider === 'codex')?.home).toBe('');
    expect(() => validSettings(s)).not.toThrow();
    for (const patch of [
        { exe: 'bad.exe' },
        { idleMinutes: 0 },
        { provider: 'bad' },
        { effort: 'unlimited' },
    ])
        expect(() => validSettings({ ...s, islands: [{ ...s.islands[0], ...patch } as any] })).toThrow();
    expect(() => validSettings({ ...s, islands: [s.islands[0], s.islands[0]] })).toThrow();
    expect(() => validOptions({ permission: 'unknown' } as any)).toThrow();
});
