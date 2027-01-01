import { marker, toolReply } from './collab.mjs';
// Fixture transport only. No provider credentials, executable, shell, or network.
import path from 'node:path';
import fs from 'node:fs';
import { uid, rows, listen, send, scenario, remember, recall } from './tape.mjs';
import { editFiles } from './task-turn.mjs';
import { modelMenu } from './model-menu.mjs';
// Record only the worker fixture's command, selected values and prompt, never MCP headers.
const worker = scenario.startsWith('agy-worker');
function received(row) {
    fs.appendFileSync(path.join(process.env.COOPLAND_DATA, 'agy-worker.jsonl'), JSON.stringify(row) + '\n');
}
if (process.argv.includes('--no-auto-update')) {
    const args = process.argv.slice(process.argv.indexOf('--no-auto-update'));
    if (args.join(' ') === '--no-auto-update --version') {
        console.log(scenario === 'grok-old' ? 'grok 1.2.3' : 'grok 2.0.25');
        process.exit(0);
    }
    if (args.join(' ') === '--no-auto-update usage --json') {
        if (scenario === 'grok-usage-error') {
            console.error('private diagnostic');
            process.exit(1);
        }
        console.log(
            JSON.stringify({
                usedPercent: 2,
                resetsAt: '2027-01-27T10:16:11Z',
                partialFailure: null,
                period: null,
                accountInfo: 'private field',
                credits: { balance: '45' },
            }),
        );
        process.exit(0);
    }
}
if (process.argv.at(-1) === 'models') {
    if (worker) {
        received({ method: 'models' });
        if (scenario === 'agy-worker-fail') process.exit(1);
        console.log('Fetching available models...\r\n');
        console.log('gemini-4-carbon-xhigh\tGemini 4 Carbon (XHigh)');
        if (scenario === 'agy-worker-unreported') {
            console.log('gemini-4-neon\tGemini 4 Neon (XHigh)');
            process.exit(0);
        }
        if (scenario !== 'agy-worker-removed') console.log('gemini-4-neon-high\tGemini 4 Neon (High)');
        if (!['agy-worker-removed', 'agy-worker-high'].includes(scenario))
            console.log('gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)');
        process.exit(0);
    }
    if (scenario === 'models-error') process.exit(1);
    console.log(
        'Fetching available models...\ngemini-4-carbon-low\tGemini 4 Carbon (Low)\ngemini-4-carbon-high\tGemini 4 Carbon (High)\ngemini-pro-orchestrator\tOrchestrator (Carbon)\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)',
    );
    process.exit(0);
}
if (process.argv.includes('usage') && process.argv.includes('--json')) {
    if (worker) received({ method: 'usage' });
    if (scenario === 'usage-error') {
        console.error('Unsupported usage command');
        process.exit(1);
    }
    if (scenario === 'usage-verify') {
        console.error('HTTP 403 Forbidden: Verify your account to continue');
        process.exit(1);
    }
    const b = (id, window, remaining_fraction, reset_time) => ({
        id,
        window,
        remaining_fraction,
        reset_time,
    });
    const groups = [
        {
            name: 'Gemini Models',
            buckets: [
                b(
                    'gemini-weekly',
                    'weekly',
                    scenario === 'usage-invalid' ? 1.5 : 0.7921,
                    '2026-12-13T04:16:04Z',
                ),
                b('gemini-5h', '5h', 0.9988, '2026-12-07T15:28:42Z'),
            ],
        },
        {
            name: 'Claude and GPT models',
            buckets: [
                b('3p-weekly', 'weekly', 0, '2026-12-08T09:19:18Z'),
                { ...b('3p-5h', '5h', 1), disabled: true },
            ],
        },
    ];
    const out =
        scenario === 'usage-json'
            ? 'not json'
            : scenario === 'usage-large'
              ? 'x'.repeat(262145)
              : JSON.stringify({
                    command: { name: 'usage', data: { groups } },
                    response: 'ignored',
                    usage: { input_tokens: 0 },
                });
    process.stdout.write(out, () => process.exit(0));
    await new Promise(() => {});
}
const fixture = k => rows('agy-acp-' + k).map(r => r.msg),
    plain = fixture('plain');
const sessions = new Map(),
    permissions = new Map();
let next = 0;
const out = m => send({ jsonrpc: '2.0', ...m }),
    result = (id, result) => out({ id, result }),
    err = (id, code, message) => out({ id, error: { code, message } });
const update = (sid, update) => out({ method: 'session/update', params: { sessionId: sid, update } });
function open(id, sid, cwd, existing, mcp) {
    if (scenario === 'acp-config' || scenario === 'acp-legacy') {
        if (!process.argv.includes('--stdio')) return err(id, -32602, 'Missing agent argument');
        const config = [
            {
                id: 'routing',
                category: 'model',
                type: 'select',
                currentValue: 'basic',
                options: [
                    {
                        group: 'pool',
                        name: 'Pool',
                        options: [
                            { value: 'basic', name: 'Basic' },
                            { value: '["pool","v2:pro"]', name: 'Pro' },
                        ],
                    },
                ],
            },
            {
                id: 'reasoning_effort',
                type: 'select',
                currentValue: 'low',
                options: [
                    { value: 'low', name: 'Low' },
                    { value: 'max', name: 'Max' },
                ],
            },
            { id: 'other', type: 'boolean', currentValue: false },
        ];
        const modes = {
            currentModeId: 'normal',
            availableModes: [
                { id: 'normal', name: 'Normal' },
                { id: 'review', name: 'Review' },
            ],
        };
        const models = {
            currentModelId: 'basic',
            availableModels: [
                { modelId: 'basic', name: 'Basic' },
                { modelId: 'pro', name: 'Pro' },
            ],
        };
        sessions.set(sid, { cwd, config, modes, models });
        remember('acp', sid, { turn: 0 });
        // Some agents announce modern config before both new and resume, then only return legacy fields.
        if (scenario === 'acp-config')
            update(sid, { sessionUpdate: 'config_option_update', configOptions: config });
        return result(id, {
            sessionId: sid,
            models,
            modes,
        });
    }
    const original = structuredClone(plain.find(m => m.result?.sessionId).result);
    original.sessionId = sid;
    if (scenario === 'agy-worker-narrow') {
        const levels = original.configOptions.find(o => o.id === 'thought_level');
        levels.options = levels.options.filter(o => o.value !== 'xhigh');
    }
    const s = { cwd, mcp, config: original.configOptions, turn: existing?.turn || 0, mode: existing?.mode };
    sessions.set(sid, s);
    remember('acp', sid, { turn: s.turn, mode: s.mode });
    // Discovery may race the session/new response, before a run can be looked up by session id.
    update(
        sid,
        plain.find(m => m.params?.update?.sessionUpdate === 'available_commands_update').params.update,
    );
    result(id, original);
}
function end(s, value) {
    clearTimeout(s.timer);
    const id = s.prompt;
    s.prompt = undefined;
    if (id !== undefined) result(id, value);
}
// Only create a fresh fixture file, exclusively, under the isolated data root.
function approvalFile(cwd) {
    const base = fs.realpathSync(process.env.COOPLAND_DATA),
        dir = fs.realpathSync(cwd),
        rel = path.relative(base, dir);
    if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel))
        throw Error('模擬路徑超出隔離範圍');
    const file = path.join(dir, 'approval-' + uid() + '.txt');
    fs.writeFileSync(file, 'hi', { flag: 'wx' });
    return file;
}
function prompt(s, sid, id, text) {
    const mode = /\[\[fake:([\w-]+)\]\]/.exec(text)?.[1] || scenario;
    s.prompt = id;
    if (text.startsWith(marker)) {
        void toolReply(s.mcp, text).then(text => {
            if (s.prompt === id) {
                update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
                end(s, { stopReason: 'end_turn' });
            }
        });
        return;
    }
    s.mode = mode;
    s.turn++;
    remember('acp', sid, { mode, turn: s.turn });
    if (['twice', 'no-once'].includes(mode)) {
        let count = 0;
        const ask = () => {
            if (count++ === 2) {
                end(s, { stopReason: 'end_turn' });
                return;
            }
            const key = String(++next);
            permissions.set(key, { s, sid, step: ask });
            out({
                id: key,
                method: 'session/request_permission',
                params: {
                    sessionId: sid,
                    toolCall: {
                        toolCallId: key,
                        title: 'Fixture ' + count,
                        kind: 'execute',
                        rawInput: { CommandLine: 'fixture ' + count },
                    },
                    options: [
                        { kind: 'allow_always', optionId: 'always' },
                        ...(mode === 'twice' ? [{ kind: 'allow_once', optionId: 'once' }] : []),
                        { kind: 'reject_once', optionId: 'deny' },
                    ],
                },
            });
        };
        ask();
        return;
    }
    if (mode === 'unsupported') {
        for (const method of ['fs/readTextFile', 'terminal/create'])
            out({ id: 'test-' + method, method, params: { sessionId: sid } });
    }
    if (mode === 'crash') return process.exit(9);
    if (mode === 'limit' || mode === 'auth')
        return err(
            id,
            mode === 'auth' ? -32000 : -32603,
            mode === 'auth' ? 'Authentication required' : 'RESOURCE_EXHAUSTED',
        );
    if (mode === 'silent' || mode === 'stuck-cancel' || mode === 'cancel') {
        update(sid, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '思考中' } });
        return;
    }
    if (mode === 'edit') {
        const paths = editFiles(s.cwd).map(p => path.resolve(s.cwd, p));
        for (const [i, p] of paths.entries()) {
            const location = i === 1 ? '/' + p.replace(/\\/g, '/') : p;
            update(sid, {
                sessionUpdate: 'tool_call',
                kind: 'edit',
                toolCallId: String(i),
                locations: [{ path: location }],
            });
            update(sid, { sessionUpdate: 'tool_call_update', toolCallId: String(i), status: 'completed' });
        }
    }
    // 12/11: agy opens subagents with invoke_subagent; the call completes at once (agy-acp-subagent.jsonl).
    if (mode === 'subagent')
        for (const [i, Model] of ['flash_lite', 'inherit'].entries()) {
            const base = {
                toolCallId: 'sub-' + i,
                name: 'invoke_subagent',
                kind: 'other',
                title: 'Run invoke_subagent',
            };
            update(sid, {
                sessionUpdate: 'tool_call',
                ...base,
                status: 'in_progress',
                rawInput: {
                    Model,
                    Prompt: 'Read README.md',
                    Role: ['First Line Reader', 'Second Line Reader'][i],
                    TypeName: 'research',
                },
            });
            update(sid, { sessionUpdate: 'tool_call_update', ...base, status: 'completed' });
        }
    let file;
    const tape = ['approval', 'cancel-pending'].includes(mode) ? fixture(mode) : plain;
    const prompts = tape.filter(m => m.method === 'session/prompt');
    const start = prompts[mode === 'plain' && s.turn > 1 ? 1 : 0];
    let pos = tape.indexOf(start) + 1;
    const step = () => {
        if (s.prompt !== id) return;
        const m = tape[pos++];
        if (!m) return;
        if (m.result?.stopReason) {
            if (mode === 'unsupported')
                setTimeout(
                    () =>
                        out({
                            id: 'late',
                            method: 'session/request_permission',
                            params: { sessionId: sid, options: [], toolCall: {} },
                        }),
                    35,
                );
            end(s, {
                ...m.result,
                stopReason: ['refusal', 'max_tokens', 'max_turn_requests'].includes(mode)
                    ? mode
                    : m.result.stopReason,
            });
            return;
        }
        if (m.method === 'session/request_permission') {
            const key = String(++next);
            s.tool = m.params.toolCall.toolCallId;
            permissions.set(key, { s, sid, step });
            out({ id: key, method: m.method, params: { ...m.params, sessionId: sid } });
            return;
        }
        if (m.method === 'session/update') {
            const u = m.params.update;
            if (mode === 'approval' && u.kind === 'edit') {
                file ??= approvalFile(s.cwd);
                u.locations = [{ path: file }];
                for (const block of u.content || []) if (block.type === 'diff') block.path = file;
            }
            update(sid, u.sessionUpdate === 'config_option_update' ? { ...u, configOptions: s.config } : u);
        }
        s.timer = setTimeout(step, mode === 'plain' ? 65 : 16);
    };
    step();
}
listen(m => {
    if (scenario.startsWith('menu-')) return modelMenu(m, scenario, out);
    const { id, method, params: p = {} } = m,
        sid = p.sessionId,
        s = sessions.get(sid);
    if (worker)
        received({
            method,
            sid,
            configId: p.configId,
            value: p.value,
            prompt: p.prompt?.at(-1)?.text,
            model: s?.config.find(o => o.id === 'model')?.currentValue,
            effort: s?.config.find(o => o.id === 'thought_level')?.currentValue,
        });
    if (m.jsonrpc !== '2.0') return err(id, -32600, 'Invalid Request');
    if (!method) {
        const wait = permissions.get(id);
        if (!wait) return;
        permissions.delete(id);
        if (wait.s.prompt === undefined || m.result?.outcome?.outcome === 'cancelled') return;
        if (m.result?.outcome?.optionId === 'deny') {
            update(wait.sid, {
                sessionUpdate: 'tool_call_update',
                toolCallId: wait.s.tool,
                status: 'failed',
            });
            end(wait.s, { stopReason: 'end_turn' });
        } else wait.step();
        return;
    }
    switch (method) {
        case 'initialize': {
            const v = structuredClone(plain.find(m => m.result?.agentInfo).result);
            if (scenario === 'acp-options') v.agentCapabilities.sessionCapabilities.options = {};
            if (scenario === 'old') v.agentInfo.version = '1.5.10';
            if (scenario === 'protocol') v.protocolVersion = 2;
            return result(id, v);
        }
        case 'session/options':
            return result(id, {
                configOptions: [
                    {
                        id: 'model',
                        type: 'select',
                        currentValue: 'basic',
                        options: [{ value: 'basic', name: 'Basic' }],
                    },
                ],
            });
        case 'session/new':
            return scenario === 'auth'
                ? err(id, -32000, 'Authentication required')
                : open(id, uid(), p.cwd, undefined, p.mcpServers?.[0]);
        case 'session/resume':
        case 'session/load': {
            const saved = recall('acp', sid);
            if (
                !saved ||
                (method === 'session/resume' && (saved.mode === 'resume-fail' || scenario === 'resume-fail'))
            )
                return err(id, -32603, 'Failed to read session');
            if (method === 'session/load')
                for (const x of fixture('load')
                    .filter(m =>
                        ['user_message_chunk', 'agent_message_chunk'].includes(
                            m.params?.update?.sessionUpdate,
                        ),
                    )
                    .slice(0, 4))
                    update(sid, x.params.update);
            return open(id, sid, p.cwd, saved, p.mcpServers?.[0]);
        }
        case 'session/close':
            sessions.delete(sid);
            return result(id, {});
        case 'session/set_model':
            if (!s?.models?.availableModels.some(x => x.modelId === p.modelId))
                return err(id, -32602, 'Unknown legacy model');
            s.models.currentModelId = p.modelId;
            return result(id, {});
        case 'session/set_mode':
            if (!s?.modes?.availableModes.some(x => x.id === p.modeId))
                return err(id, -32602, 'Unknown legacy mode');
            s.modes.currentModeId = p.modeId;
            update(sid, { sessionUpdate: 'current_mode_update', currentModeId: p.modeId });
            return result(id, {});
        case 'session/set_config_option': {
            const o = s?.config.find(o => o.id === p.configId);
            if (
                !o ||
                !o.options?.flatMap(x => x.options ?? [x]).some(x => x.value === p.value) ||
                (scenario === 'bad-level' && o.category === 'thought_level')
            )
                return err(id, -32602, 'Thinking level is not offered');
            if (scenario !== 'agy-worker-mismatch' || o.id !== 'thought_level') o.currentValue = p.value;
            if (o.id === 'routing') {
                s.config[1].id = 'depth';
                s.config[1].category = 'thought_level';
                update(sid, { sessionUpdate: 'config_option_update', configOptions: s.config });
            }
            return result(id, { configOptions: s.config });
        }
        case 'session/prompt':
            if (scenario === 'acp-config' || scenario === 'acp-legacy')
                return result(id, { stopReason: 'end_turn' });
            // Every text block: CoopLand may put a note about extra folders before the user's text.
            return s
                ? prompt(s, sid, id, (p.prompt ?? []).map(b => b.text ?? '').join('\n'))
                : err(id, -32603, 'Unknown session');
        case 'session/cancel':
            if (!s || s.mode === 'stuck-cancel') return;
            if (s.tool)
                update(sid, { sessionUpdate: 'tool_call_update', toolCallId: s.tool, status: 'failed' });
            return end(
                s,
                fixture(s.mode === 'cancel-pending' ? 'cancel-pending' : 'cancel').find(
                    m => m.result?.stopReason === 'cancelled',
                ).result,
            );
        default:
            return err(id, -32601, 'Method not found');
    }
});
