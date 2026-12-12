// Standalone fixture-contract checks; no Electron, model, test runner package or network.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
const base = path.resolve('.cache/test');
fs.mkdirSync(base, { recursive: true });
for (const provider of ['codex', 'claude'])
    for (const mode of [
        'quota',
        'burn',
        'limit-reset',
        'plain',
        'allow',
        'deny',
        'interrupt',
        'crash',
        'limit',
        'silent',
        'unknown',
        ...(provider === 'claude' ? ['ask', 'skip'] : []),
    ])
        test(`${provider} ${mode}`, { timeout: 6000 }, async () => {
            const codex = provider === 'codex',
                root = fs.mkdtempSync(path.join(base, 'fixture-')),
                script = codex ? 'fake-codex-app-server.mjs' : 'fake-claude.mjs',
                child = spawn(
                    process.execPath,
                    [
                        path.resolve('test/fakes', script),
                        '--scenario',
                        ['allow', 'deny'].includes(mode) ? 'approval' : mode === 'skip' ? 'ask' : mode,
                    ],
                    {
                        cwd: root,
                        shell: false,
                        windowsHide: true,
                        env: {
                            ...process.env,
                            COOPLAND_DATA: root,
                            CODEX_HOME: root,
                            CLAUDE_CONFIG_DIR: root,
                            COOPLAND_SILENT_MS: '60',
                            COOPLAND_FAKE_RESET_MS: '300',
                        },
                    },
                );
            const wait = ms => new Promise(r => setTimeout(r, ms)),
                history = [];
            let seq = 0,
                done = false,
                fail = '';
            child.stderr.on('data', s => (fail += s));
            const closed = new Promise(r =>
                child.once('close', c => {
                    done = true;
                    r(c);
                }),
            );
            const take = async fn => {
                const end = Date.now() + 3500;
                while (Date.now() < end) {
                    const i = history.findIndex(fn);
                    if (i >= 0) return history.splice(i, 1)[0];
                    if (done) break;
                    await wait(8);
                }
                throw Error('Missing event: ' + fn + ' ' + fail);
            };
            createInterface({ input: child.stdout }).on('line', s => history.push(JSON.parse(s)));
            const write = m => child.stdin.write(JSON.stringify(m) + '\n'),
                rpc = async (method, params = {}) => {
                    const id = ++seq;
                    write({ id, method, params });
                    return take(m => m.id === id && !m.method);
                };
            try {
                if (mode === 'unknown') {
                    if (codex) assert.equal((await rpc('not-supported')).error.code, -32601);
                    else {
                        write({
                            type: 'control_request',
                            request_id: 'x',
                            request: { subtype: 'not-supported' },
                        });
                        assert.equal(
                            (await take(m => m.type === 'control_response')).response.subtype,
                            'error',
                        );
                    }
                    return;
                }
                const read = async () => {
                    if (codex)
                        return (await rpc('account/rateLimits/read', { excludeResetCreditDetails: true }))
                            .result;
                    write({
                        type: 'control_request',
                        request_id: 'quota',
                        request: { subtype: 'get_usage' },
                    });
                    return (await take(m => m.response?.request_id === 'quota')).response.response;
                };
                if (mode === 'quota') {
                    if (codex) {
                        await rpc('initialize');
                        assert.ok((await rpc('account/rateLimits/read')).error);
                        assert.equal((await read()).ordinaryUsageAllowed, true);
                    } else {
                        write({
                            type: 'control_request',
                            request_id: 'init',
                            request: { subtype: 'initialize' },
                        });
                        await take(m => m.response?.request_id === 'init');
                        const q = await read();
                        assert.equal(q.rate_limits_available, true);
                        assert.equal(q.session.total_cost_usd, 0);
                        assert.ok(q.rate_limits.five_hour.utilization_precise > 1);
                    }
                    return;
                }
                let t, r;
                if (codex) {
                    await rpc('initialize');
                    write({ method: 'initialized' });
                    t = (await rpc('thread/start', { cwd: root })).result.thread.id;
                    r = (await rpc('turn/start', { threadId: t, input: [{ type: 'text', text: '測試' }] }))
                        .result.turn.id;
                } else {
                    write({
                        type: 'control_request',
                        request_id: 'init',
                        request: { subtype: 'initialize' },
                    });
                    await take(m => m.type === 'control_response');
                    write({ type: 'user', message: { role: 'user', content: '測試' } });
                }
                if (mode === 'burn') {
                    for (let n = 1; n <= 2; n++)
                        await take(m =>
                            codex
                                ? m.method === 'thread/tokenUsage/updated' &&
                                  m.params.tokenUsage.total.inputTokens === 50000 * n
                                : m.event?.message?.usage?.input_tokens === 50000,
                        );
                    if (codex) await rpc('turn/interrupt', { threadId: t, turnId: r });
                    else
                        write({
                            type: 'control_request',
                            request_id: 'stop',
                            request: { subtype: 'interrupt' },
                        });
                    const end = await take(m =>
                        codex ? m.method === 'turn/completed' : m.type === 'result',
                    );
                    assert.equal(
                        codex ? end.params.turn.status : end.terminal_reason,
                        codex ? 'interrupted' : 'aborted_streaming',
                    );
                    return;
                }
                if (mode === 'limit-reset') {
                    await take(m => (codex ? m.method === 'turn/completed' : m.type === 'result'));
                    let q = await read();
                    assert.equal(
                        codex ? q.ordinaryUsageAllowed : q.rate_limits.seven_day.utilization === 10,
                        false,
                    );
                    await wait(350);
                    q = await read();
                    assert.equal(
                        codex ? q.ordinaryUsageAllowed : q.rate_limits.seven_day.utilization === 10,
                        true,
                    );
                    return;
                }
                if (mode === 'crash') {
                    assert.equal(await closed, 9);
                    return;
                }
                if (['deny', 'allow'].includes(mode)) {
                    const m = await take(m =>
                        codex
                            ? m.method?.endsWith('/requestApproval')
                            : m.request?.subtype === 'can_use_tool',
                    );
                    await wait(90);
                    assert.ok(!history.some(m => m.type === 'result' || m.method === 'turn/completed'));
                    if (codex)
                        write({ id: m.id, result: { decision: mode === 'allow' ? 'accept' : 'decline' } });
                    else
                        write({
                            type: 'control_response',
                            response: {
                                request_id: m.request_id,
                                subtype: 'success',
                                response:
                                    mode === 'allow'
                                        ? { behavior: 'allow', updatedInput: m.request.input }
                                        : { behavior: 'deny', message: '拒絕' },
                            },
                        });
                }
                if (mode === 'ask' || mode === 'skip') {
                    const m = await take(m => m.request?.tool_name === 'AskUserQuestion');
                    const q = m.request.input.questions[0];
                    assert.ok(q.options.some(o => o.label === 'Red'));
                    const response =
                        mode === 'skip'
                            ? { behavior: 'deny', message: '使用者略過這個問題' }
                            : {
                                  behavior: 'allow',
                                  updatedInput: { ...m.request.input, answers: { [q.question]: 'Red' } },
                              };
                    write({
                        type: 'control_response',
                        response: { request_id: m.request_id, subtype: 'success', response },
                    });
                }
                if (mode === 'interrupt') {
                    await take(m =>
                        codex
                            ? m.method === 'item/agentMessage/delta'
                            : m.event?.delta?.type === 'text_delta',
                    );
                    if (codex) await rpc('turn/interrupt', { threadId: t, turnId: r });
                    else
                        write({
                            type: 'control_request',
                            request_id: 'stop',
                            request: { subtype: 'interrupt' },
                        });
                }
                const ending = await take(m => (codex ? m.method === 'turn/completed' : m.type === 'result'));
                if (mode === 'interrupt') {
                    assert.equal(
                        codex ? ending.params.turn.status : ending.terminal_reason,
                        codex ? 'interrupted' : 'aborted_streaming',
                    );
                    if (codex) {
                        const totals = history
                            .filter(m => m.method === 'thread/tokenUsage/updated')
                            .map(m => m.params.tokenUsage.total);
                        assert.equal(totals.length, 2);
                        assert.deepEqual(totals[0], totals[1]);
                    } else {
                        assert.equal(ending.total_cost_usd, 0.1819066);
                        const ack = history.findIndex(m => m.response?.request_id === 'stop');
                        const late = history.findIndex(
                            m => m.event?.type === 'message_delta' && m.event.delta.stop_reason === null,
                        );
                        const stop = history.findIndex(m => m.event?.type === 'message_stop');
                        assert.ok(ack >= 0 && ack < late && late < stop);
                        for (const k of [
                            'input_tokens',
                            'cache_read_input_tokens',
                            'cache_creation_input_tokens',
                            'output_tokens',
                        ])
                            assert.equal(ending.usage[k], 0);
                    }
                } else if (mode === 'limit') {
                    if (codex) assert.equal(ending.params.turn.error.codexErrorInfo, 'usageLimitExceeded');
                    else
                        assert.ok(
                            ending.is_error && history.some(m => m.rate_limit_info?.status === 'rejected'),
                        );
                } else
                    assert.equal(
                        codex ? ending.params.turn.status : ending.subtype,
                        codex ? 'completed' : 'success',
                    );
                if (mode === 'ask' || mode === 'skip')
                    assert.equal(
                        history.filter(m => m.type === 'assistant').at(-1).message.content[0].text,
                        mode === 'ask' ? 'Red' : '（略過）',
                    );
                if (mode === 'deny') assert.match(JSON.stringify(history), /拒絕/);
            } finally {
                child.stdin.end();
                if (!done) child.kill();
                await closed;
                try {
                    fs.rmSync(root, { recursive: true, force: true });
                } catch {}
            }
        });

test('ACP v1 fixture: handshake, session/new, string permission ID, final counters', async () => {
    const { rows } = await import('./tape.mjs'),
        tape = rows('agy-acp-approval'),
        sample = key => tape.find(x => x.msg.result?.[key]).msg.result;
    const root = fs.mkdtempSync(path.join(base, 'fixture-acp-')),
        p = spawn(process.execPath, [path.resolve('test/fakes/fake-acp.mjs'), '--scenario', 'approval'], {
            cwd: root,
            env: { ...process.env, COOPLAND_DATA: root },
            windowsHide: true,
        });
    const lines = createInterface({ input: p.stdout })[Symbol.asyncIterator](),
        closed = new Promise(done => p.once('close', done));
    const send = m => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
    const take = async fn => {
        for (;;) {
            const row = await lines.next();
            assert.ok(!row.done);
            const m = JSON.parse(row.value);
            assert.equal(m.jsonrpc, '2.0');
            if (fn(m)) return m;
        }
    };
    const timeout = setTimeout(() => p.kill(), 8000);
    try {
        send({ id: 1, method: 'initialize', params: tape[0].msg.params });
        assert.deepEqual((await take(m => m.id === 1)).result, sample('agentInfo'));
        send({ id: 2, method: 'session/new', params: { cwd: root, mcpServers: [] } });
        const v = (await take(m => m.id === 2)).result;
        assert.ok(v.sessionId);
        for (const k of ['models', 'modes', 'configOptions', '_meta'])
            assert.deepEqual(v[k], sample('sessionId')[k]);
        send({
            id: 3,
            method: 'session/prompt',
            params: { sessionId: v.sessionId, prompt: [{ type: 'text', text: '[[fake:approval]]' }] },
        });
        const q = await take(m => m.method === 'session/request_permission');
        assert.equal(typeof q.id, 'string');
        assert.deepEqual(
            q.params.options,
            tape.find(x => x.msg.method === 'session/request_permission').msg.params.options,
        );
        send({
            id: q.id,
            result: { outcome: { outcome: 'selected', optionId: q.params.options[0].optionId } },
        });
        assert.deepEqual((await take(m => m.id === 3)).result.usage, sample('usage').usage);
    } finally {
        clearTimeout(timeout);
        p.stdin.end();
        p.kill();
        await closed;
        try {
            fs.rmSync(root, { recursive: true, force: true });
        } catch {}
    }
});
