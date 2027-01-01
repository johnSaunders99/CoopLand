import { marker, toolReply } from './collab.mjs';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
// Replay only recorded protocol messages. Tool payloads are data, never commands.
import { rows, listen, send, uid, scenario } from './tape.mjs';
const plain = rows('dsh-acp-plain').map(r => r.msg),
    nokey = rows('dsh-acp-nokey').map(r => r.msg),
    sessions = new Map(),
    asked = new Map();
let next = 0;
const answer = (id, result) => send({ jsonrpc: '2.0', id, result });
listen(({ id, method, params: p }) => {
    if (scenario === 'menu-dsh' && process.env.COOPLAND_FAKE === '1') {
        appendFileSync(
            join(process.env.COOPLAND_DATA, 'menu.jsonl'),
            JSON.stringify({
                method,
                scratch: process.cwd().includes('acp-probe-'),
                configId: p?.configId,
                value: p?.value,
                servers: p?.mcpServers?.length,
            }) + '\n',
        );
    }
    // The client's answer to one of our permission requests.
    if (!method && asked.has(String(id))) {
        const go = asked.get(String(id));
        asked.delete(String(id));
        return go();
    }
    if (method === 'initialize') return answer(id, plain[1].result);
    if (method === 'session/new' || method === 'session/resume') {
        const sessionId = p.sessionId || uid(),
            configOptions = structuredClone(plain[3].result.configOptions);
        if (scenario === 'dsh-nokey')
            configOptions[0].options = configOptions[0].options.filter(g => g.group !== 'deepseek-account');
        sessions.set(sessionId, { configOptions, n: 0, mcp: p.mcpServers?.[0] });
        return answer(id, { sessionId, configOptions });
    }
    const s = sessions.get(p.sessionId);
    if (method === 'session/set_config_option') {
        const field = s.configOptions.find(o => o.id === p.configId);
        if (!field?.options.flatMap(o => o.options ?? [o]).some(o => o.value === p.value))
            throw Error('Unknown option');
        field.currentValue = p.value;
        return answer(id, { configOptions: s.configOptions });
    }
    if (method === 'session/prompt') {
        const text = p.prompt?.[0]?.text;
        if (text?.startsWith(marker)) {
            void toolReply(s.mcp, text).then(text => {
                send({
                    jsonrpc: '2.0',
                    method: 'session/update',
                    params: {
                        sessionId: p.sessionId,
                        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
                    },
                });
                answer(id, { stopReason: 'end_turn' });
            });
            return;
        }
        if (
            !s.configOptions[0].options
                .find(g => g.group === 'deepseek-account')
                ?.options.some(o => o.value === s.configOptions[0].currentValue)
        )
            return send({ jsonrpc: '2.0', id, error: nokey.find(m => m.error).error });
        // dsh-acp's own request shape: the tool call id only, and one-shot choices (allow-once, reject-once).
        const requests = text?.includes('[[fake:twice]]') ? 2 : text?.includes('[[fake:approval]]') ? 1 : 0;
        if (requests) {
            let count = 0;
            const ask = () => {
                if (count++ === requests) return answer(id, { stopReason: 'end_turn' });
                const call = 'call-' + count,
                    key = 'permission-' + ++next;
                send({
                    jsonrpc: '2.0',
                    method: 'session/update',
                    params: {
                        sessionId: p.sessionId,
                        update: {
                            sessionUpdate: 'tool_call',
                            toolCallId: call,
                            title: 'Fixture ' + count,
                            kind: 'execute',
                            status: 'pending',
                            rawInput: { command: 'fixture ' + count },
                        },
                    },
                });
                asked.set(key, ask);
                send({
                    jsonrpc: '2.0',
                    id: key,
                    method: 'session/request_permission',
                    params: {
                        sessionId: p.sessionId,
                        toolCall: { toolCallId: call },
                        options: [
                            { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
                            { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
                        ],
                    },
                });
            };
            ask();
            return;
        }
        const call = plain.filter(m => m.method === 'session/prompt')[Math.min(s.n++, 1)],
            start = plain.indexOf(call);
        for (const m of plain.slice(start + 1)) {
            if (m.method === 'session/update')
                send({ ...m, params: { ...m.params, sessionId: p.sessionId } });
            else if (m.id === call.id) return answer(id, m.result);
        }
    }
    if (method === 'session/close') return answer(id, {});
});
