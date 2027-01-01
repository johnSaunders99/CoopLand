import { marker, toolReply } from './collab.mjs';
import { boardProbe } from './board-probe.mjs';
import { codexQuota, exhaust } from './quota.mjs';
import { uid, send, scenario, rows, listen, Tape, remember, recall } from './tape.mjs';
const base = rows('codex-appserver-plain'),
    frames = new Map(),
    approvals = new Map(),
    sums = new Map();
import { options, finish, editFiles } from './task-turn.mjs';
import { join } from 'node:path';
import { appendFileSync } from 'node:fs';
const dirs = new Map(),
    terminals = new Map();
let next = 0;
const traceResult = method => {
    const id = base.find(r => r.dir === 'out' && r.msg.method === method).msg.id;
    return base.find(r => r.dir === 'in' && r.msg.id === id && !r.msg.method).msg.result;
};
function end(f, status, error = null) {
    clearTimeout(f.burn);
    f.tape?.stop();
    frames.delete(f.threadId);
    for (const [id, gate] of eliciting) if (gate.f === f) eliciting.delete(id);
    for (const [id, a] of approvals) if (a === f) approvals.delete(id);
    send({
        method: 'turn/completed',
        params: { threadId: f.threadId, turn: { id: f.turnId, status, error } },
    });
}
function reportTotal(f) {
    const total = {
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningOutputTokens: 0,
        totalTokens: 0,
        ...sums.get(f.threadId),
    };
    send({ method: 'account/rateLimits/updated', params: { rateLimits: codexQuota().rateLimits } });
    send({
        method: 'thread/tokenUsage/updated',
        params: { threadId: f.threadId, turnId: f.turnId, tokenUsage: { total } },
    });
}
function workTurn(f, mode) {
    const delay = Math.max(120, Number(process.env.COOPLAND_MINUTE_MS) || 1500),
        id = uid();
    const event = (method, params) =>
        send({ method, params: { threadId: f.threadId, turnId: f.turnId, ...params } });
    event('turn/started', { turn: { id: f.turnId, status: 'inProgress' } });
    const reply = text => {
        event('item/completed', { item: { type: 'agentMessage', id: uid(), text } });
        reportTotal(f);
        end(f, 'completed');
    };
    if (mode === 'async-question') {
        event('item/completed', {
            item: {
                type: 'agentMessage',
                id,
                delivery: 'async',
                text: '',
                questions: [
                    { title: 'Pick one', options: ['A', 'B'] },
                    { title: 'Any notes?', options: null },
                ],
            },
        });
        f.steer = text => reply('received ' + text);
        return;
    }
    if (mode === 'steer') {
        f.steer = text => reply('one ' + text);
        f.burn = setTimeout(() => reply('one'), delay * 5);
        return;
    }
    if (mode === 'subagent') {
        const child = { threadId: uid(), turnId: uid() },
            spawn = {
                type: 'collabAgentToolCall',
                id,
                tool: 'spawnAgent',
                prompt: 'fixture child',
                model: 'fixture',
                reasoningEffort: 'low',
                receiverThreadIds: [child.threadId],
                agentsStates: { [child.threadId]: { status: 'running' } },
            };
        event('item/completed', { item: spawn });
        frames.set(child.threadId, child);
        event('turn/started', { threadId: child.threadId, turn: { id: child.turnId, rootTurnId: f.turnId } });
        child.burn = setTimeout(() => {
            event('item/completed', {
                threadId: child.threadId,
                turnId: child.turnId,
                item: { type: 'agentMessage', id: uid(), text: 'beta' },
            });
            sums.set(child.threadId, { inputTokens: 11, outputTokens: 2, totalTokens: 13 });
            reportTotal(child);
            end(child, 'completed');
        }, delay);
        f.burn = setTimeout(() => {
            sums.set(f.threadId, { inputTokens: 20, outputTokens: 5, totalTokens: 25 });
            reply('parent only');
        }, delay * 2);
        return;
    }
    const command = {
        id,
        type: 'commandExecution',
        command: 'fixture command',
        processId: '123',
        source: 'unifiedExecStartup',
    };
    event('item/started', { item: { ...command, status: 'inProgress' } });
    // bghold: the command outlives its turn as a Codex background terminal. bgint: it disappears when the turn is interrupted.
    if (mode === 'bghold' || mode === 'bgint') {
        const processId = String(4000 + terminals.size),
            row = {
                itemId: id,
                processId,
                command: 'fixture command',
                cwd: dirs.get(f.threadId) ?? '',
                osPid: null,
                cpuPercent: 3.5,
                rssKb: 2048,
            };
        terminals.set(processId, { threadId: f.threadId, row });
        event('item/commandExecution/outputDelta', { itemId: id, delta: 'started\n' });
        if (mode === 'bghold') reply('launched');
        else f.interrupted = () => terminals.delete(processId);
        return;
    }
    const output = mode === 'longfg' ? 'BEGIN\n' + 'fixture line\n'.repeat(260) + 'END' : 'done';
    if (mode === 'longfg') event('item/commandExecution/outputDelta', { itemId: id, delta: output });
    let held = '';
    if (mode === 'bgleave') {
        held = String(4000 + terminals.size);
        terminals.set(held, {
            threadId: f.threadId,
            row: {
                itemId: id,
                processId: held,
                command: 'fixture command',
                cwd: '',
                osPid: null,
                cpuPercent: null,
                rssKb: null,
            },
        });
        reply('launched');
    }
    setTimeout(() => {
        terminals.delete(held);
        if (mode !== 'longfg') event('item/commandExecution/outputDelta', { itemId: id, delta: 'done' });
        event('item/completed', {
            item: { ...command, aggregatedOutput: output, exitCode: 0, status: 'completed' },
        });
        if (mode !== 'bgleave') reply('complete');
    }, delay * 3);
}
const endpoints = new Map();
const sample = rows('codex-mcp-elicitation').find(
    row => row.msg.method === 'mcpServer/elicitation/request',
).msg;
const eliciting = new Map();
let elicitationId = sample.id;
function askMcp(f, tool, params, server, properties, after, mode = 'form', caller = f) {
    const id = elicitationId++,
        base = sample.params;
    const _meta = {
        ...base._meta,
        tool_name: tool,
        tool_description: 'Fixture tool',
        tool_params: params,
        tool_params_display: Object.entries(params).map(([name, value]) => ({
            name,
            value,
            display_name: name,
        })),
    };
    eliciting.set(id, { f, after });
    send({
        method: sample.method,
        id,
        params: {
            ...base,
            threadId: caller.threadId,
            turnId: caller.turnId,
            serverName: server,
            mode,
            _meta,
            message: `Allow the ${server} MCP server to run tool "${tool}"?`,
            requestedSchema: { ...base.requestedSchema, properties },
        },
    });
}
// Plan mode (12/11): one question (none with [[fake:noask]]), answered through the gate above, then the proposed plan.
function planTurn(f) {
    const event = (method, params) =>
        send({ method, params: { threadId: f.threadId, turnId: f.turnId, ...params } });
    event('turn/started', { turn: { id: f.turnId, status: 'inProgress' } });
    const propose = choice => {
        const id = uid(),
            text = `# 計畫\n\n1. 先看${choice}的程式\n2. 改好後跑測試`;
        event('item/started', { item: { type: 'plan', id, text: '' } });
        event('item/plan/delta', { itemId: id, delta: text.slice(0, 4) });
        event('item/completed', { item: { type: 'plan', id, text } });
        event('item/completed', { item: { type: 'agentMessage', id: uid(), text: '計畫如上，等你確認。' } });
        reportTotal(f);
        end(f, 'completed');
    };
    if (f.prompt.includes('[[fake:noask]]')) return propose('介面');
    const id = elicitationId++,
        secret = f.prompt.includes('[[fake:secret]]');
    eliciting.set(id, { f, after: res => propose(res?.answers?.scope?.answers?.[0] || '（沒回答）') });
    send({
        method: 'item/tool/requestUserInput',
        id,
        params: {
            threadId: f.threadId,
            turnId: f.turnId,
            itemId: uid(),
            isBlocking: true,
            questions: [
                {
                    id: 'scope',
                    header: '範圍',
                    question: '要先改哪一塊？',
                    isOther: true,
                    isSecret: secret,
                    options: [
                        { label: '介面', description: '先改畫面' },
                        { label: '後端', description: '先改資料' },
                    ],
                },
            ],
        },
    });
}
function play(f) {
    if (f.opt.mode === 'board-probe') return boardProbe.start(f, endpoints.get(f.threadId), askMcp, end);
    if (f.opt.mode.startsWith('elicit-')) {
        const k = f.opt.mode.slice(7);
        send({
            method: 'turn/started',
            params: { threadId: f.threadId, turn: { id: f.turnId, status: 'inProgress' } },
        });
        askMcp(
            f,
            k === 'builtin' ? 'coopland_list_islands' : 'inspect',
            { topic: 'fixture' },
            k === 'builtin' ? 'coopland' : 'fixture_server',
            k === 'fields' ? { query: { type: 'string' } } : {},
            res => {
                send({
                    method: 'item/completed',
                    params: {
                        threadId: f.threadId,
                        turnId: f.turnId,
                        item: { type: 'agentMessage', id: uid(), text: JSON.stringify(res) },
                    },
                });
                end(f, 'completed');
            },
            k === 'url' ? 'url' : 'form',
        );
        return;
    }
    if (f.prompt.startsWith(marker) || f.prompt.startsWith('[[coop-review]]')) {
        const emit = (method, params) =>
            send({ method, params: { threadId: f.threadId, turnId: f.turnId, ...params } });
        emit('turn/started', { turn: { id: f.turnId, status: 'inProgress' } });
        const finish = text => {
            if (frames.get(f.threadId) !== f) return;
            emit('item/completed', { item: { type: 'agentMessage', id: uid(), text } });
            reportTotal(f);
            end(f, 'completed');
        };
        if (f.prompt.startsWith(marker)) {
            const { name, args } = JSON.parse(f.prompt.slice(marker.length));
            askMcp(f, 'coopland_' + name, args ?? {}, 'coopland', {}, res => {
                if (res.action === 'accept') void toolReply(endpoints.get(f.threadId), f.prompt).then(finish);
                else finish('user rejected MCP tool call');
            });
        } else
            f.burn = setTimeout(
                () => finish('Review complete. {"criteria_met":true,"reasons":[]}'),
                Number(process.env.COOPLAND_COLLAB_DELAY) || (f.opt.mode === 'collab-demo' ? 6500 : 1600),
            );
        return;
    }
    const scenario = f.opt.mode;
    if (scenario === 'async-question') return workTurn(f, scenario);
    if (['subagent', 'bg', 'bgleave', 'bghold', 'bgint', 'steer', 'longfg'].includes(scenario))
        return workTurn(f, scenario);
    const mode =
        scenario === 'compact' || scenario === 'auto-compact'
            ? scenario
            : ['preview', 'preview-external'].includes(scenario)
              ? 'edit'
              : scenario === 'approval' || scenario === 'worker-command'
                ? 'approval'
                : scenario === 'interrupt'
                  ? 'interrupt'
                  : 'plain';
    const source = rows('codex-appserver-' + mode);
    const boundary = source.findIndex(x => x.msg?.method === 'thread/compact/start');
    const slice = source
        .slice(
            f.compact ? boundary + 1 : source.findIndex(x => x.msg?.method === 'turn/started'),
            !f.compact && boundary >= 0 ? boundary : undefined,
        )
        .filter(x => x.dir === 'in' && x.msg.method);
    const start = { ...(sums.get(f.threadId) || {}) };
    if (scenario === 'slow') {
        const idx = slice.findIndex(r => r.msg.method === 'item/agentMessage/delta');
        if (idx >= 0)
            slice.splice(
                idx,
                0,
                ...['整理', '檢查', '交付'].map(delta => ({
                    msg: { ...slice[idx].msg, params: { ...slice[idx].msg.params, delta } },
                })),
            );
    }
    f.tape = new Tape(slice, r => {
        const m = r.msg,
            p = m.params || {};
        if (['preview', 'preview-external'].includes(scenario))
            for (const c of p.item?.changes ?? [])
                c.path = join(
                    dirs.get(f.threadId),
                    scenario === 'preview-external' ? '../outside.txt' : 'notes.txt',
                );
        if (p.threadId) p.threadId = f.threadId;
        if (p.turnId) p.turnId = f.turnId;
        if (p.turn) p.turn.id = f.turnId;
        if (m.method === 'account/rateLimits/updated') p.rateLimits = codexQuota().rateLimits;
        if (m.method === 'turn/completed') {
            if (scenario === 'interrupt') return false;
            const plan = finish(f.opt, dirs.get(f.threadId), 'north');
            if (plan)
                send({
                    method: 'item/completed',
                    params: { threadId: f.threadId, item: { type: 'agentMessage', id: 'plan', text: plan } },
                });
            end(f, p.turn.status, p.turn.error);
            return false;
        }
        if (m.method.endsWith('/requestApproval')) {
            // Keep the recorded PowerShell wrapper and choices, but execute in the fixture project.
            if (scenario === 'worker-command') p.cwd = dirs.get(f.threadId);
            m.id = ++next;
            approvals.set(m.id, f);
            f.item = p.itemId;
            send(m);
            return false;
        }
        if (m.method === 'thread/tokenUsage/updated') {
            if (scenario === 'context-high')
                p.tokenUsage.last.totalTokens = Math.ceil(p.tokenUsage.modelContextWindow * 0.82);
            const u = p.tokenUsage.total;
            // The compact recording repeats the previous total, not a second model charge.
            if (f.compact) p.tokenUsage.total = start;
            else for (const k in u) u[k] += start[k] || 0;
            sums.set(f.threadId, p.tokenUsage.total);
            remember('codex', f.threadId, p.tokenUsage.total);
        }
        send(m);
        if (m.method === 'turn/started') {
            if (['edit', 'edit-slow', 'edit-shell'].includes(scenario)) {
                f.burn = setTimeout(
                    () => {
                        try {
                            const changes = editFiles(dirs.get(f.threadId)).map(path => ({ path }));
                            for (const stage of ['started', 'completed'])
                                send({
                                    method: 'item/' + stage,
                                    params: {
                                        threadId: f.threadId,
                                        turnId: f.turnId,
                                        item: {
                                            id: 'edit',
                                            ...(scenario === 'edit-shell'
                                                ? { type: 'commandExecution', command: 'fixture edit' }
                                                : { type: 'fileChange', changes }),
                                            status: 'completed',
                                        },
                                    },
                                });
                            f.tape.next();
                        } catch (e) {
                            end(f, 'failed', { message: e.message });
                        }
                    },
                    scenario === 'edit-slow' ? 1500 : 0,
                );
                return false;
            }
            if (scenario === 'slow') {
                f.tape.delay = Math.round(1500 / slice.length);
                reportTotal(f);
            }
            if (scenario === 'interrupt') reportTotal(f);
            if (scenario === 'crash') {
                setTimeout(() => process.exit(9), 60);
                return false;
            }
            if (exhaust('codex', scenario)) {
                send({
                    method: 'account/rateLimits/updated',
                    params: { rateLimits: codexQuota().rateLimits },
                });
                send({
                    method: 'item/completed',
                    params: {
                        threadId: f.threadId,
                        item: {
                            id: 'progress',
                            type: 'fileChange',
                            changes: [{ path: 'draft.md' }],
                            status: 'completed',
                        },
                    },
                });
                end(f, 'failed', { message: '模擬額度用盡', codexErrorInfo: 'usageLimitExceeded' });
                return false;
            }
            if (scenario === 'burn') {
                let n = 0;
                const step = () => {
                    const u = {
                        ...start,
                        inputTokens: (start.inputTokens || 0) + ++n * 50000,
                        outputTokens: start.outputTokens || 0,
                        cachedInputTokens: 0,
                        reasoningOutputTokens: 0,
                    };
                    sums.set(f.threadId, u);
                    remember('codex', f.threadId, u);
                    reportTotal(f);
                    f.burn = setTimeout(() => (n < 8 ? step() : end(f, 'completed')), 300);
                };
                step();
                return false;
            }
            if (scenario === 'limit') {
                end(f, 'failed', { message: '模擬額度用盡', codexErrorInfo: 'usageLimitExceeded' });
                return false;
            }
            if (scenario === 'silent') {
                f.tape.next(Number(process.env.COOPLAND_SILENT_MS) || 60000);
                return false;
            }
            if (scenario === 'repeat') {
                for (let i = 0; i < 3; i++)
                    for (const stage of ['started', 'completed'])
                        send({
                            method: 'item/' + stage,
                            params: {
                                threadId: f.threadId,
                                turnId: f.turnId,
                                item: {
                                    id: 'repeat' + i,
                                    type: 'commandExecution',
                                    command: 'npm test',
                                    aggregatedOutput: '測試失敗',
                                    exitCode: 1,
                                },
                            },
                        });
                f.tape.next(8000);
                return false;
            }
        }
        if (scenario === 'interrupt' && m.method === 'item/agentMessage/delta') return false;
        return true;
    });
    f.tape.next();
}
listen(m => {
    const ok = result => send({ id: m.id, result }),
        bad = () => send({ id: m.id, error: { code: -32601, message: 'Unknown request' } }),
        p = m.params || {};
    if (!m.method) {
        if (boardProbe.answer(m)) return;
        const gate = eliciting.get(m.id);
        if (gate) {
            eliciting.delete(m.id);
            if (frames.get(gate.f.threadId) === gate.f) gate.after(m.result ?? m.error);
            return;
        }
        const f = approvals.get(m.id);
        if (!f) return bad();
        approvals.delete(m.id);
        if (['decline', 'cancel'].includes(m.result?.decision)) {
            send({
                method: 'item/completed',
                params: {
                    threadId: f.threadId,
                    turnId: f.turnId,
                    item: {
                        type: 'commandExecution',
                        id: f.item,
                        status: 'declined',
                        aggregatedOutput: '已拒絕執行',
                    },
                },
            });
            end(f, 'completed');
        } else if (['accept', 'acceptForSession'].includes(m.result?.decision)) f.tape.next();
        else bad();
        return;
    }
    switch (m.method) {
        case 'account/rateLimits/read':
            if (p.excludeResetCreditDetails !== true) return bad();
            ok(codexQuota());
            break;
        case 'initialize':
        case 'account/usage/read':
            ok(traceResult(m.method));
            break;
        case 'initialized':
            break;
        case 'collaborationMode/list':
            if (process.env.COOPLAND_FAKE_NO_PLAN) return bad();
            ok({
                data: [
                    { name: 'Plan', mode: 'plan', model: null, reasoning_effort: 'medium' },
                    { name: 'Default', mode: 'default', model: null, reasoning_effort: null },
                ],
            });
            break;
        case 'model/list':
            ok({
                data: [
                    {
                        model: 'fixture',
                        isDefault: true,
                        defaultReasoningEffort: 'high',
                        supportedReasoningEfforts: [
                            { reasoningEffort: 'low' },
                            { reasoningEffort: 'high' },
                            { reasoningEffort: 'max' },
                        ],
                    },
                ],
            });
            break;
        case 'thread/start':
        case 'thread/resume': {
            const r = traceResult('thread/start'),
                id = p.threadId || uid();
            if (p.threadId) {
                const saved = recall('codex', id);
                if (!saved) return send({ id: m.id, error: { code: -32602, message: '找不到模擬對話串' } });
                sums.set(id, saved);
            } else remember('codex', id, {});
            endpoints.set(id, p.config?.['mcp_servers.coopland']);
            if (!p.threadId) boardProbe.register(id, p.dynamicTools);
            dirs.set(id, p.cwd);
            ok({ ...r, thread: { ...r.thread, id }, instructionSources: [p.cwd + '\\AGENTS.md'] });
            break;
        }
        case 'thread/compact/start': {
            if (!dirs.has(p.threadId) || frames.has(p.threadId)) return bad();
            const f = {
                threadId: p.threadId,
                turnId: uid(),
                prompt: '',
                opt: options('', 'compact'),
                compact: true,
            };
            frames.set(f.threadId, f);
            ok({});
            play(f);
            break;
        }
        case 'turn/start': {
            // The first item may be an extra-folder notice rather than the user's message.
            const prompt = p.input?.at(-1)?.text ?? '';
            const f = {
                threadId: p.threadId,
                turnId: uid(),
                prompt,
                opt: options(prompt, scenario),
                ask: p.approvalPolicy === 'untrusted',
            };
            frames.set(f.threadId, f);
            ok({ turn: { id: f.turnId, status: 'inProgress' } });
            // What each turn asked for, so tests can check Plan mode's sandbox and mode switches.
            if (process.env.COOPLAND_DATA)
                appendFileSync(
                    join(process.env.COOPLAND_DATA, 'fixture-codex-turns.jsonl'),
                    JSON.stringify({
                        threadId: p.threadId,
                        prompt: f.prompt,
                        collaborationMode: p.collaborationMode ?? null,
                        sandbox: p.sandboxPolicy?.type,
                        approvalPolicy: p.approvalPolicy,
                        effort: p.effort ?? null,
                        model: p.model ?? null,
                        ...(p.serviceTierForTurn !== undefined
                            ? { serviceTierForTurn: p.serviceTierForTurn }
                            : {}),
                        ...(p.serviceTier !== undefined ? { serviceTier: p.serviceTier } : {}),
                    }) + '\n',
                );
            if (p.collaborationMode?.mode === 'plan') return planTurn(f);
            // 24c: the recorded warning an older Codex sends for a model it does not know.
            if (f.opt.mode === 'fallback') {
                const w = base.find(
                    x => x.msg?.method === 'warning' && /fallback metadata/.test(x.msg.params?.message),
                ).msg;
                send({ ...w, params: { ...w.params, threadId: f.threadId } });
            }
            play(f);
            break;
        }
        case 'turn/steer': {
            const f = frames.get(p.threadId);
            if (!f || p.expectedTurnId !== f.turnId) return bad();
            ok({ turnId: f.turnId });
            send({
                method: 'item/completed',
                params: {
                    threadId: f.threadId,
                    turnId: f.turnId,
                    item: { type: 'userMessage', id: uid(), content: p.input },
                },
            });
            f.steer?.(p.input[0].text);
            return;
        }
        case 'turn/interrupt': {
            const f = frames.get(p.threadId);
            if (!f || p.turnId !== f.turnId) return bad();
            ok({});
            f.interrupted?.();
            reportTotal(f);
            end(f, 'interrupted');
            break;
        }
        case 'thread/backgroundTerminals/list':
            if (process.env.COOPLAND_FAKE_NO_TERMINALS) return bad();
            ok({
                data: [...terminals.values()].filter(t => t.threadId === p.threadId).map(t => t.row),
                nextCursor: null,
            });
            break;
        case 'thread/backgroundTerminals/terminate': {
            const t = terminals.get(p.processId);
            if (!t || t.threadId !== p.threadId) {
                ok({ terminated: false });
                break;
            }
            terminals.delete(p.processId);
            ok({ terminated: true });
            break;
        }
        case 'thread/backgroundTerminals/clean':
            for (const [k, t] of terminals) if (t.threadId === p.threadId) terminals.delete(k);
            ok({});
            break;
        default:
            bad();
    }
});
