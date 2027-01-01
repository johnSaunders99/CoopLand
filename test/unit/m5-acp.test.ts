import { acpEffort } from '../fixtures/effort-catalog';
import { tempDir } from '../fixtures/temp-dir';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Store, uuid, validOptions, validIsland } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { AcpTurn, acpCounts, acpTool, acpPath } from '../../src/main/providers/acp-turn';
import { Acp, limitedAcpCommand, optionId } from '../../src/main/providers/acp';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApprovalButtons, ChatCommandStatus } from '../../src/renderer/allow-commands';
import { Normalizer } from '../../src/main/providers/normalize';
import type { Island, Thread, Options } from '../../src/shared/types';
const samples = (name: string) =>
    fs
        .readFileSync(`test/fixtures/cli-samples/agy-acp-${name}.jsonl`, 'utf8')
        .trim()
        .split(/\r?\n/)
        .map(l => JSON.parse(l).msg);
let root: string, s: Service, i: Island, t: Thread;
const open = () => new Service(new Store(root), () => {});
beforeEach(() => {
    root = tempDir(path.resolve('.cache/test/acp-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    s = open();
    const cfg = structuredClone(s.db.settings);
    cfg.checkpoints.enabled = false;
    i = { ...cfg.islands[0], id: uuid(), provider: 'acp', args: ['acp'], name: 'Antigravity 島' };
    cfg.islands.push(i);
    s.settings(cfg);
    t = s.thread(s.create(s.project(root), i.id));
});
afterEach(() => {
    s.close();
    vi.unstubAllEnvs();
});
async function wait(fn: () => unknown) {
    await vi.waitFor(() => expect(fn()).toBeTruthy(), { timeout: 7000, interval: 15 });
}
const records = (th = t) => s.db.logs[th.id] || [];
const raw = (th = t) =>
    fs
        .readFileSync(s.db.file('raw', th.id), 'utf8')
        .trim()
        .split('\n')
        .map(l => JSON.parse(l));
const send = (mode: string, o: Partial<Options> = {}, th = t) =>
    s.send(th.id, `[[fake:${mode}]]`, { ...th.options, ...o });
async function done(u: string, th = t) {
    const ended = () => records(th).find(e => e.turnId === u && e.kind === 'turn.ended');
    await wait(ended);
    return ended()!.data;
}
const outgoing = (th = t) =>
    raw(th)
        .filter(x => x.dir === 'out')
        .map(x => x.msg);
test('五桶用量：兩份樣本總和與缺欄位', () => {
    for (const [name, total] of [
        ['approval', 36743],
        ['plain', 11910],
    ] as const) {
        const u = samples(name).find(m => m.result?.usage).result.usage,
            c = acpCounts(u);
        expect(Object.values(c).reduce((a, b) => a + b, 0)).toBe(total);
        if (name === 'approval') expect(c).toMatchObject({ output: 245, reasoning: 205 });
    }
    expect(acpCounts({ inputTokens: 2 })).toEqual({ input: 2 });
    expect(acpCounts({ outputTokens: 9 })).not.toHaveProperty('output');
});
test('usage_update 只產生上下文，預算只在正式收據提醒', async () => {
    const emit = vi.fn(),
        turn = new AcpTurn(new Normalizer(emit, i.id));
    turn.update({ sessionUpdate: 'usage_update', size: 1048576, used: 12345 });
    expect(emit.mock.calls).toEqual([['context', { size: 1048576, used: 12345, source: 'cli-live' }]]);
    const u = send('plain', { budget: 1000 });
    expect((await done(u)).status).toBe('completed');
    expect(outgoing().some(m => m.method === 'session/cancel')).toBe(false);
    expect(s.monitor.box.items.find(x => x.kind === 'budget')?.budget?.used).toBe(11910);
});
test('ACP 路徑：磁碟機、短路徑上層與相對路徑', () => {
    expect(
        acpTool('C:\\a', {
            locations: [{ path: '/C:/a/b.txt' }],
            content: [{ type: 'diff', path: 'C:\\a\\b.txt' }],
        }),
    ).toMatchObject({ fullPaths: ['C:\\a\\b.txt'], relativePaths: ['b.txt'] });
    const real = (p: string) => {
        if (p === 'C:\\LONGDI~1') return 'C:\\long directory';
        throw Error();
    };
    expect(acpPath('C:\\long directory', '/C:/LONGDI~1/new.txt', real)).toBe('C:\\long directory\\new.txt');
});
test('批准使用原始字串 id；只允許供應者列出的三種決定', async () => {
    const u = send('approval');
    await wait(() => s.active.get(t.id)?.approvals.size);
    const request = records().find(e => e.kind === 'approval.requested')!.data;
    expect(request.session).toBe(false);
    expect(
        fs
            .readdirSync(root)
            .some(f => f.startsWith('approval-') && fs.readFileSync(path.join(root, f), 'utf8') === 'hi'),
    ).toBe(true);
    expect(() => s.decide(t.id, request.id, 'session')).toThrow('不能授予');
    s.decide(t.id, request.id, 'allow');
    await done(u);
    const labels = records()
        .filter(e => e.kind === 'activity')
        .map(e => e.data.label as string);
    expect(labels.slice(labels.lastIndexOf('連線中…') + 1)).toContain('等待回應');
    expect(labels.slice(labels.findIndex(l => l.startsWith('等你批准')))).not.toContain('連線中…');
    expect(outgoing()).toContainEqual({
        jsonrpc: '2.0',
        id: '1',
        result: { outcome: { outcome: 'selected', optionId: 'allow' } },
    });
    const os = ['allow_once', 'allow_always', 'reject_once'].map((kind, j) => ({ kind, optionId: 'o' + j }));
    expect((['allow', 'session', 'deny'] as const).map(d => optionId(os, d))).toEqual(['o0', 'o1', 'o2']);
    expect(() => optionId([], 'deny')).toThrow();
});
test('停止待批准與縮時取消逾時，不把自動結案當成允許', async () => {
    vi.stubEnv('COOPLAND_MINUTE_MS', '800');
    let u = send('cancel-pending');
    await wait(() => s.active.get(t.id)?.approvals.size);
    await s.stop(t.id);
    expect((await done(u)).status).toBe('interrupted');
    expect(outgoing().find(m => m.result?.outcome)?.result.outcome).toEqual({ outcome: 'cancelled' });
    expect(records().find(e => e.kind === 'approval.resolved')?.data.by).toBe('auto');
    u = send('stuck-cancel');
    await wait(() => records().some(e => e.turnId === u && e.kind === 'reasoning.delta'));
    await s.stop(t.id);
    expect(await done(u)).toMatchObject({ status: 'interrupted', reason: 'agent 沒有回應取消' });
    expect((await done(send('plain'))).status).toBe('completed');
});
test('only unambiguous structured calls at the session root qualify, never a display title', () => {
    const call = { toolCallId: 'x', kind: 'execute', title: 'dir', rawInput: { command: 'dir' } };
    expect(limitedAcpCommand(call, root)).toBe('dir');
    for (const change of [
        { kind: 'other' },
        { name: 'unknown' },
        { rawInput: undefined },
        { rawInput: { command: 'git push' } },
        { rawInput: { command: 'dir', cwd: root + '/..' } },
        { rawInput: { CommandLine: 'dir', command: 'ls' } },
        { args: { command: 'rm x' } },
        { args: { command: 'dir', env: {} } },
        { status: 'completed' },
        { locations: [{ path: 'elsewhere' }] },
        { cwd: 'elsewhere' },
        { content: [{ type: 'diff' }] },
    ])
        expect(limitedAcpCommand({ ...call, ...change }, root), JSON.stringify(change)).toBeUndefined();
});
test('ACP single-use grant is explicit, revocable, session-bound and not Turbo', async () => {
    const other = s.thread(s.create(t.project, i.id));
    const ask = async (th = t, mode = 'approval') => {
        const turn = send(mode, { permission: 'ask' }, th);
        await wait(() => s.active.get(th.id)?.approvals.size);
        const d = records(th).find(e => e.turnId === turn && e.kind === 'approval.requested')!.data;
        return { turn, d };
    };
    const first = await ask(),
        ticket = first.d.acpTicket;
    expect(ticket).toBeTypeOf('string');
    const buttons = (floating: boolean) =>
        renderToStaticMarkup(
            createElement(ApprovalButtons, {
                s: s.snapshot(),
                thread: t.id,
                data: first.d,
                run: vi.fn(),
                floating,
            }),
        );
    expect(buttons(false)).toContain('allow-chat-commands');
    expect(buttons(true)).not.toContain('allow-chat-commands');
    expect(() => s.acpCommands(t.id, uuid())).toThrow();
    expect(() => s.acpCommands(other.id, ticket)).toThrow();
    s.acpCommands(t.id, ticket);
    await done(first.turn);
    expect(s.snapshot().acpCommandThreads).toEqual([t.id]);
    expect(renderToStaticMarkup(createElement(ChatCommandStatus, { thread: t, run: vi.fn() }))).toContain(
        '撤銷授權',
    );
    expect(buttons(false)).not.toContain('allow-chat-commands');
    const automatic = send('approval');
    await done(automatic);
    expect(records().find(e => e.turnId === automatic && e.kind === 'permission.auto')?.data).toMatchObject({
        by: 'chat',
        detail: 'dir',
    });
    expect(outgoing().flatMap(m => m.result?.outcome?.optionId ?? [])).toEqual(['allow', 'allow']);
    expect(t.options.permission).toBe('ask');
    expect(s.island(i.id).defaultMode).toBeUndefined();
    const separate = await ask(other);
    expect(() => s.acpCommands(other.id, ticket)).toThrow();
    s.decide(other.id, separate.d.id, 'deny');
    await done(separate.turn, other);
    const risky = await ask(t, 'cancel-pending');
    expect(risky.d.acpTicket).toBeUndefined();
    expect(() => s.acpCommands(t.id, ticket)).toThrow();
    s.decide(t.id, risky.d.id, 'deny');
    await done(risky.turn);
    s.acpCommands(t.id, null);
    expect(s.snapshot().acpCommandThreads).toEqual([]);
    const again = await ask();
    expect(() => s.acpCommands(t.id, ticket)).toThrow();
    s.acpCommands(t.id, again.d.acpTicket);
    await done(again.turn);
    s.close();
    s = open();
    t = s.thread(t.id);
    expect(s.snapshot().acpCommandThreads).toEqual([]);
    const restarted = await ask();
    s.acpCommands(t.id, restarted.d.acpTicket);
    await done(restarted.turn);
    const blocked = await ask(t, 'cancel-pending');
    await s.stop(t.id);
    expect((await done(blocked.turn)).status).toBe('interrupted');
    expect(s.snapshot().acpCommandThreads).toEqual([]);
}, 30000);
test('id-only requests use same-turn evidence; stale, ambiguous and unsupported requests still ask', async () => {
    const u = send('silent', { permission: 'ask' });
    await wait(() => records().some(e => e.kind === 'reasoning.delta'));
    const provider = s.pool.get(i.id) as Acp,
        run = s.active.get(t.id)!;
    const ack = (run.accepted = vi.fn());
    const frame = (method: string, params: object, id?: string) =>
        provider['message']({ method, id, params: { sessionId: t.remote, ...params } }, i.id);
    const update = (toolCallId: string, command: string) =>
        frame('session/update', {
            update: {
                sessionUpdate: 'tool_call',
                kind: 'execute',
                toolCallId,
                title: 'dir',
                rawInput: { command },
            },
        });
    const once = { kind: 'allow_once', optionId: 'one' },
        always = { kind: 'allow_always', optionId: 'all' };
    const request = (id: string, options = [once], extra = {}) => {
        frame(
            'session/request_permission',
            {
                toolCall: { toolCallId: id },
                options: [...options, { kind: 'reject_once', optionId: 'no' }],
                ...extra,
            },
            id,
        );
        return records().find(e => e.kind === 'approval.requested' && e.data.id === id)?.data;
    };
    frame('session/update', { update: { sessionUpdate: 'usage_update', used: 8, size: 100 } });
    expect(ack).not.toHaveBeenCalled();
    update('changed', 'dir');
    const ticket = request('changed')!.acpTicket;
    expect(ticket).toBeTypeOf('string');
    update('changed', 'git push');
    expect(() => s.acpCommands(t.id, ticket)).toThrow();
    s.decide(t.id, 'changed', 'deny');
    update('first', 'pwd');
    s.acpCommands(t.id, request('first')!.acpTicket);
    update('second', 'Get-Location');
    expect(request('second', [always, once])).toBeUndefined();
    expect(outgoing().find(m => m.id === 'second')?.result.outcome.optionId).toBe('one');
    for (const id of ['unknown', 'persistent', 'ambiguous', 'outside', 'unsafe']) {
        if (id !== 'unknown') update(id, id === 'unsafe' ? 'dir; git push' : 'dir');
        const data = request(
            id,
            id === 'persistent' ? [always] : id === 'ambiguous' ? [once, once] : [once],
            id === 'outside' ? { cwd: '..' } : {},
        );
        expect(data, id).toBeDefined();
        expect(data?.acpTicket).toBeUndefined();
        s.decide(t.id, id, 'deny');
    }
    expect(records().filter(e => e.kind === 'permission.auto')).toHaveLength(1);
    await s.stop(t.id);
    await done(u);
});
test('ACP grants cannot apply to workers or plan mode, and archiving ends them', async () => {
    const worker = s.thread(s.createWorker(t, i.id, t.options, 'review', 'turn'));
    for (const [th, mode] of [
        [worker, 'default'],
        [t, 'plan'],
        [t, 'default'],
    ] as const) {
        const turn = send('approval', { permission: 'ask', mode }, th);
        await wait(() => s.active.get(th.id)?.approvals.size);
        const d = records(th).find(e => e.turnId === turn && e.kind === 'approval.requested')!.data;
        if (th === worker || mode === 'plan') {
            expect(d.acpTicket).toBeUndefined();
            expect(() => s.acpCommands(th.id, uuid())).toThrow();
            s.decide(th.id, d.id, 'deny');
        } else s.acpCommands(th.id, d.acpTicket);
        await done(turn, th);
    }
    expect(s.snapshot().acpCommandThreads).toEqual([t.id]);
    s.archive(t.id, true);
    s.archive(t.id, false);
    expect(s.snapshot().acpCommandThreads).toEqual([]);
});
test.each(['resume', 'resume-fail'])('接回 %s：依型號、等級、模式重設；load 歷史只留原始紀錄', async mode => {
    const opts = { model: 'gemini-4-carbon', effort: 'low', mode: 'plan' };
    s.models[i.id] = [{ model: opts.model, default: false, efforts: ['low'], capabilities: acpEffort }];
    await done(send(mode, opts));
    s.close();
    s = open();
    t = s.thread(t.id);
    const u = send('plain', opts);
    await done(u);
    const calls = outgoing(),
        start = calls.findIndex(m => m.method === 'session/resume'),
        end = calls.slice(start);
    expect(start).toBeGreaterThan(-1);
    expect(end.some(m => m.method === 'session/load')).toBe(mode === 'resume-fail');
    expect(
        end
            .filter(m => m.method === 'session/set_config_option')
            .map(m => [m.params.configId, m.params.value]),
    ).toEqual([
        ['model', opts.model],
        ['thought_level', 'low'],
        ['mode', 'plan'],
    ]);
    expect(
        records().filter(e => e.turnId === u && e.kind === 'message.done' && e.data.role === 'assistant'),
    ).toHaveLength(1);
    if (mode === 'resume-fail')
        expect(raw().filter(x => x.msg.params?.update?.sessionUpdate === 'user_message_chunk')).toHaveLength(
            2,
        );
});
test.each([
    ['auth', 'failed', 'auth'],
    ['limit', 'limit', 'limit'],
    ['bad-level', 'failed', 'other'],
    ['refusal', 'failed', 'other'],
    ['max_tokens', 'completed', null],
    ['protocol', 'failed', 'protocol'],
    ['crash', 'failed', 'crash'],
])('錯誤與停止原因 %s（額度規則未經真機驗證）', async (mode, status, category) => {
    vi.stubEnv('COOPLAND_SCENARIO', mode!);
    s.models[i.id] = [{ model: 'gemini-4-neon', default: true, efforts: ['low'], capabilities: acpEffort }];
    const u = send(mode!, { effort: 'low' });
    expect((await done(u)).status).toBe(status);
    if (category) expect(records().find(e => e.kind === 'error')?.data.category).toBe(category);
    if (mode === 'bad-level') expect(outgoing().some(m => m.method === 'session/prompt')).toBe(false);
    if (mode === 'max_tokens') expect((await done(u)).reason).toBe('agent 已達輸出上限');
});
test('型號等級來自組合，快取跨重開保留方案、預設及版本', async () => {
    await done(send('plain'));
    const models = s.models[i.id];
    expect(models.find(m => m.model === 'gemini-4-neon')?.efforts).toHaveLength(4);
    expect(models.find(m => m.model === 'claude-opus-5-5')?.efforts).toHaveLength(3);
    s.close();
    s = open();
    expect(s.models[i.id]).toEqual(models);
    expect(s.acp[i.id]).toMatchObject({
        cached: true,
        version: '1.5.25',
        tier: 'Google AI Pro',
        defaults: { thought_level: 'high' },
    });
    expect(s.pool.size).toBe(0);
});
test('custom ACP quota stays unknown without scheduling or automatic resume', async () => {
    i.exe = path.join(root, 'custom.exe');
    s.island(i.id).exe = i.exe;
    await s.limits.refresh(i.id);
    expect(s.pool.size).toBe(0);
    const u = send('limit');
    await done(u);
    expect(t.resumeHold).toEqual({ turn: u, reason: 'unknown' });
    expect(s.limits.values[i.id].allowed).toBe(false);
    const read = vi.spyOn(s.limits, 'refresh');
    await s.limits.tick(Date.now() + 86400001);
    expect(read).not.toHaveBeenCalled();
    expect(outgoing().filter(m => m.method === 'session/prompt')).toHaveLength(1);
});
test('島參數、家目錄與回合模式的供應者邊界', () => {
    for (const args of [
        ['--dangerously-skip-permissions'],
        ['acp', '--dangerously-skip-permissions=true'],
        Array(17).fill('x'),
        ['acp', 'a'.repeat(201)],
        ['acp', '\0'],
    ])
        expect(() => validIsland({ ...i, args })).toThrow();
    expect(() => validIsland({ ...i, home: root })).toThrow();
    for (const provider of ['codex', 'claude'] as const) {
        expect(() => validIsland({ ...i, provider })).toThrow();
        expect(() =>
            validOptions({ ...t.options, mode: provider === 'codex' ? 'turbo' : 'plan' }, provider),
        ).toThrow();
    }
    expect(() => validOptions({ ...t.options, permission: 'full' }, 'acp')).not.toThrow();
    // Codex Plan mode (12/11) is the one mode Codex takes.
    expect(() =>
        validOptions({ permission: 'ask', effort: '', model: '', mode: 'plan' }, 'codex'),
    ).not.toThrow();
});
test('同程序雙 session：回覆、批准與原始紀錄按串分派', async () => {
    const other = s.thread(s.create(t.project, i.id)),
        a = send('approval'),
        b = send('plain', {}, other);
    await wait(() => s.active.get(t.id)?.approvals.size);
    await done(b, other);
    s.decide(t.id, '1', 'allow');
    await done(a);
    expect(s.pool.size).toBe(1);
    expect(s.index().activeServers).toContain(i.id);
    expect(other.remote).not.toBe(t.remote);
    for (const th of [other, t])
        expect(
            raw(th)
                .filter(x => x.msg.method === 'session/update')
                .every(x => x.msg.params.sessionId === th.remote),
        ).toBe(true);
    expect(records(other).some(e => e.kind === 'approval.requested')).toBe(false);
});
test('未宣告的檔案與終端能力回 -32601，晚到的批准直接取消', async () => {
    await done(send('unsupported'));
    await wait(() => outgoing().find(m => m.id === 'late'));
    for (const method of ['fs/readTextFile', 'terminal/create'])
        expect(outgoing().find(m => m.id === 'test-' + method)?.error.code).toBe(-32601);
    expect(outgoing().find(m => m.id === 'late')?.result.outcome).toEqual({ outcome: 'cancelled' });
    expect(records().some(e => e.kind === 'approval.requested')).toBe(false);
});
test('舊版本仍可工作，初始化資訊採用 agent 回報版本', async () => {
    vi.stubEnv('COOPLAND_SCENARIO', 'old');
    expect((await done(send('plain'))).status).toBe('completed');
    expect(s.acp[i.id].version).toBe('1.5.10');
});
test('Turbo is conversation-local and only answers allow_once', async () => {
    const u = send('twice', { permission: 'full' });
    expect((await done(u)).status).toBe('completed');
    const decisions = outgoing().flatMap(m => m.result?.outcome?.optionId ?? []);
    expect(decisions).toEqual(['once', 'once']);
    expect(
        records()
            .filter(e => e.kind === 'permission.auto')
            .map(e => e.data.params),
    ).toEqual([expect.stringContaining('fixture 1'), expect.stringContaining('fixture 2')]);
    expect(records().some(e => e.kind === 'approval.requested')).toBe(false);
    expect(s.index().inbox.filter(i => i.thread === t.id && i.kind === 'approval')).toHaveLength(0);
    expect(t.options.mode).toBe('accept-edits');
    expect(outgoing().some(m => m.params?.value === 'turbo')).toBe(false);
    const v = send('approval', { permission: 'ask', mode: 'default' });
    await wait(() => s.active.get(t.id)?.approvals.size);
    s.decide(t.id, [...s.active.get(t.id)!.approvals.keys()][0], 'deny');
    await done(v);
    expect(records().filter(e => e.kind === 'permission.auto')).toHaveLength(2);
});
test('DeepSeek Turbo: CoopLand answers its requests too; its island default is Turbo or nothing', async () => {
    const d: Island = {
        ...i,
        id: uuid(),
        preset: 'dsh',
        args: ['--profile', 'acp'],
        name: 'DeepSeek 島',
        defaultMode: 'turbo',
    };
    s.settings({ ...s.db.settings, islands: [...s.db.settings.islands, d] });
    const th = s.thread(s.create(t.project, d.id));
    expect(th.options.permission).toBe('full');
    expect((await done(send('twice', {}, th), th)).status).toBe('completed');
    expect(outgoing(th).flatMap(m => m.result?.outcome?.optionId ?? [])).toEqual([
        'allow-once',
        'allow-once',
    ]);
    expect(records(th).filter(e => e.kind === 'permission.auto')).toHaveLength(2);
    expect(records(th).some(e => e.kind === 'approval.requested')).toBe(false);
    const ask = s.thread(s.create(t.project, d.id));
    const u = send('approval', { permission: 'ask', mode: undefined }, ask);
    await wait(() => s.active.get(ask.id)?.approvals.size);
    s.decide(ask.id, [...s.active.get(ask.id)!.approvals.keys()][0], 'deny');
    await done(u, ask);
    expect(records(ask).some(e => e.kind === 'permission.auto')).toBe(false);
    expect(outgoing(ask).flatMap(m => m.result?.outcome?.optionId ?? [])).toEqual(['reject-once']);
    const other = (defaultMode: string) =>
        s.settings({
            ...s.db.settings,
            islands: s.db.settings.islands.map(x => (x.id === d.id ? { ...x, defaultMode } : x)),
        });
    expect(() => other('accept-edits')).toThrow();
});
test('Turbo without allow_once asks, never grants persistent access; new threads inherit island mode', async () => {
    s.settings({
        ...s.db.settings,
        islands: s.db.settings.islands.map(x => (x.id === i.id ? { ...x, defaultMode: 'turbo' } : x)),
    });
    const th = s.thread(s.create(t.project, i.id));
    expect(th.options).toMatchObject({ permission: 'full', mode: 'default' });
    const u = send('no-once', {}, th);
    await wait(() => s.active.get(th.id)?.approvals.size);
    const key = [...s.active.get(th.id)!.approvals.keys()][0];
    expect(() => s.decide(th.id, key, 'session')).toThrow();
    s.decide(th.id, key, 'deny');
    await done(u, th);
    expect(records(th).some(e => e.kind === 'permission.auto')).toBe(false);
    expect(outgoing(th).flatMap(m => m.result?.outcome?.optionId ?? [])).toEqual(['deny']);
    expect(() => validOptions({ ...t.options, permission: 'read' }, 'acp')).toThrow();
    expect(() => validOptions({ ...th.options }, 'acp', 'dsh')).not.toThrow();
    expect(() => validOptions({ ...t.options, mode: 'turbo' }, 'acp')).toThrow();
});
