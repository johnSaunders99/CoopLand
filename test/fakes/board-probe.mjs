// Fixture only. Exercise the real stdio round trip and the loopback endpoint supplied by the app.
// The scripted "probe:" inputs below never participate in authorization.
import { send, uid } from './tape.mjs';

const dynamic = new Map(),
    replies = new Map();
export const boardProbe = {
    register(thread, tools) {
        if (Array.isArray(tools)) dynamic.set(thread, tools);
    },
    answer(m) {
        const finish = replies.get(m.id);
        if (!finish) return false;
        replies.delete(m.id);
        finish(m.result ?? m.error);
        return true;
    },
    start(f, ep, askMcp, end) {
        const origin = { threadId: f.threadId, turnId: f.turnId };
        const event = (method, params) => send({ method, params: { ...origin, ...params } });
        const report = (id, data) =>
            event('item/completed', {
                item: { type: 'agentMessage', id, text: JSON.stringify(data) },
            });
        const http = async (method, params) => {
            if (!/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(ep?.url)) throw Error('Missing local endpoint');
            const r = await fetch(ep.url, {
                method: 'POST',
                redirect: 'error',
                headers: { Authorization: ep.http_headers.Authorization, 'Content-Type': 'application/json' },
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
            });
            if (!r.ok) throw Error('MCP HTTP ' + r.status);
            return (await r.json()).result;
        };
        event('turn/started', { turn: { id: f.turnId, status: 'inProgress' } });
        f.steer = text => {
            if (!text.startsWith('probe:')) return report(uid(), { received: text });
            const q = JSON.parse(text.slice(6));
            const { id, op, args = {}, child } = q;
            const where = child ?? origin;
            if (op === 'finish') {
                report(id, { finished: true });
                return end(f, 'completed');
            }
            if (op === 'spawn') {
                event('turn/started', {
                    threadId: child.threadId,
                    turn: { id: child.turnId, rootTurnId: f.turnId, status: 'inProgress' },
                });
                return report(id, { spawned: true });
            }
            if (op === 'dynamic') {
                const tool = 'coopland_board_read';
                const spec = dynamic.get(f.threadId)?.find(x => x.type === 'function' && x.name === tool);
                if (!spec) return report(id, { error: 'not_advertised' });
                const call = { namespace: null, tool, arguments: args };
                const item = {
                    type: 'dynamicToolCall',
                    id: uid(),
                    ...call,
                    status: 'inProgress',
                    contentItems: null,
                    success: null,
                };
                event('item/started', { ...where, item, startedAtMs: Date.now() });
                const request = uid();
                replies.set(request, result => {
                    event('item/completed', {
                        ...where,
                        item: { ...item, ...result, status: result.success ? 'completed' : 'failed' },
                        completedAtMs: Date.now(),
                    });
                    report(id, result);
                });
                send({
                    id: request,
                    method: 'item/tool/call',
                    params: { ...where, ...call, callId: item.id },
                });
                return;
            }
            if (op !== 'mcp') throw Error('Unknown probe');
            const name = q.name ?? 'coopland_request_board_read';
            const probe = async () => {
                const { tools } = await http('tools/list', {});
                if (!tools.some(t => t.name === name)) return report(id, { error: 'not_advertised' });
                const item = {
                    type: 'mcpToolCall',
                    id: uid(),
                    server: 'coopland',
                    tool: name,
                    status: 'inProgress',
                    arguments: args,
                    result: null,
                    error: null,
                };
                event('item/started', { ...where, item, startedAtMs: Date.now() });
                if (f.ask) {
                    const decision = await new Promise(resolve =>
                        askMcp(f, name, args, 'coopland', {}, resolve, 'form', where),
                    );
                    if (decision.action !== 'accept') {
                        event('item/completed', {
                            ...where,
                            item: {
                                ...item,
                                status: 'failed',
                                error: { message: 'user rejected MCP tool call' },
                            },
                            completedAtMs: Date.now(),
                        });
                        return report(id, { error: 'declined' });
                    }
                }
                const result = await http('tools/call', { name, arguments: args });
                event('item/completed', {
                    ...where,
                    item: { ...item, result, status: result.isError ? 'failed' : 'completed' },
                    completedAtMs: Date.now(),
                });
                report(id, result);
            };
            void probe().catch(e => report(id, { error: e.message }));
        };
    },
};
