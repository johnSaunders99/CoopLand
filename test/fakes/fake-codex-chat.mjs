// F1 群聊島: a Codex app-server chat member in simulation (12/11). Answers initialize, thread/start or thread/resume and
// turn/start like Codex 0.175, and records what it was given (thread params, the text, the decision on any approval it
// asked for) in COOPLAND_DATA/fixture-chat-calls.jsonl. Threads live in COOPLAND_DATA/fixture-codex-threads.json, so a
// resumed id that was never started fails the way a lost thread does. Each thread reports one MCP server, fake_tools,
// unless the thread config switches it off by name (mcp_servers.fake_tools.enabled = false).
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { randomUUID } from 'node:crypto';
const root = process.env.COOPLAND_DATA,
    send = m => process.stdout.write(JSON.stringify(m) + '\n');
const threadsFile = root && path.join(root, 'fixture-codex-threads.json');
const threads = () => {
    try {
        return JSON.parse(fs.readFileSync(threadsFile, 'utf8'));
    } catch {
        return [];
    }
};
let start, approvalReply;
const mcp = (threadId, config) => {
    if (config?.['mcp_servers.fake_tools.enabled'] === false) return;
    for (const status of ['starting', 'ready'])
        send({
            method: 'mcpServer/startupStatus/updated',
            params: { threadId, name: 'fake_tools', status, error: null },
        });
};
const record = extra => {
    if (root)
        fs.appendFileSync(
            path.join(root, 'fixture-chat-calls.jsonl'),
            JSON.stringify({
                provider: 'codex',
                args: process.argv.slice(2),
                cwd: process.cwd(),
                codexHome: process.env.CODEX_HOME ?? null,
                ...extra,
            }) + '\n',
        );
};
readline.createInterface({ input: process.stdin }).on('line', line => {
    let m;
    try {
        m = JSON.parse(line);
    } catch {
        return;
    }
    if (m.id != null && !m.method) {
        if (m.id === 'approval-1') approvalReply?.(m);
        return;
    }
    if (m.method === 'initialize')
        return send({ id: m.id, result: { userAgent: 'fake-codex-chat/0.175.0' } });
    if (m.method === 'thread/start') {
        const id = randomUUID();
        start = { method: m.method, params: m.params };
        if (threadsFile && !m.params?.ephemeral)
            fs.writeFileSync(threadsFile, JSON.stringify([...threads(), id]));
        send({
            id: m.id,
            result: { thread: { id }, model: m.params?.model ?? 'gpt-6.2-sol', instructionSources: [] },
        });
        return mcp(id, m.params?.config);
    }
    if (m.method === 'thread/resume') {
        start = { method: m.method, params: m.params };
        if (!threads().includes(m.params?.threadId))
            return send({ id: m.id, error: { code: -32600, message: 'thread not found' } });
        send({
            id: m.id,
            result: {
                thread: { id: m.params.threadId },
                model: m.params?.model ?? 'gpt-6.2-sol',
                instructionSources: [],
            },
        });
        return mcp(m.params.threadId, m.params?.config);
    }
    if (m.method !== 'turn/start') return;
    const threadId = m.params.threadId,
        turnId = randomUUID(),
        text = (m.params.input ?? []).map(b => b.text ?? '').join('\n');
    send({ id: m.id, result: { turn: { id: turnId, status: 'inProgress' } } });
    const event = (method, params) => send({ method, params: { threadId, turnId, ...params } });
    const name = /You are ([^,\n]+),/.exec(start?.params?.baseInstructions ?? '')?.[1]?.trim() ?? 'Someone';
    const news = text.split('\n## New since you last spoke\n')[1]?.split('\n---\n')[0] ?? '',
        last =
            news
                .split('\n')
                .filter(l => l.startsWith('[User] '))
                .at(-1)
                ?.slice(7) ?? '';
    if (news.includes('[[fake:crash]]')) {
        record({ start, text });
        process.exit(3);
    }
    if (news.includes('[[fake:limit]]')) {
        record({ start, text });
        return event('turn/completed', {
            turn: {
                id: turnId,
                status: 'failed',
                error: { message: 'You have hit your usage limit.', codexErrorInfo: 'usageLimitExceeded' },
            },
        });
    }
    const answer = decision => {
        record({ start, text, ...(decision ? { approval: decision } : {}) });
        const reply = last ? `${name} 收到：${last.slice(0, 60)}` : `${name} 想聊聊今天的天氣。`;
        event('item/completed', {
            item: { type: 'agentMessage', id: randomUUID(), text: reply, phase: 'final_answer' },
        });
        const last2 = {
            totalTokens: 930,
            inputTokens: 900,
            cachedInputTokens: 100,
            cacheWriteInputTokens: 0,
            outputTokens: 30,
            reasoningOutputTokens: 4,
        };
        event('thread/tokenUsage/updated', {
            tokenUsage: { last: last2, total: last2, modelContextWindow: 258400 },
        });
        event('turn/completed', { turn: { id: turnId, status: 'completed', error: null } });
    };
    // [[fake:tool]]: Codex asks to run a command anyway; the reply waits for CoopLand's decision.
    if (news.includes('[[fake:tool]]')) {
        approvalReply = r => answer(r.result ?? r.error);
        return send({
            id: 'approval-1',
            method: 'item/commandExecution/requestApproval',
            params: { threadId, turnId, itemId: 'cmd-1', command: 'dir' },
        });
    }
    setTimeout(() => answer(), Number(process.env.COOPLAND_FAKE_CHAT_MS) || 60);
});
