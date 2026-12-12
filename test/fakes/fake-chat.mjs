// F1 群聊島: a Claude Code chat member in simulation. Records what it was given (argv, cwd, memory switch, stdin)
// in COOPLAND_DATA/fixture-chat-calls.jsonl so tests can check exactly what a member receives.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { randomUUID } from 'node:crypto';
const send = m => process.stdout.write(JSON.stringify(m) + '\n');
const arg = k => {
    const i = process.argv.indexOf(k);
    return i < 0 ? undefined : process.argv[i + 1];
};
const resume = arg('--resume'),
    session = resume ?? randomUUID(),
    system = arg('--system-prompt') ?? '';
const name = /You are ([^,\n]+),/.exec(system)?.[1]?.trim() ?? 'Someone';
const root = process.env.COOPLAND_DATA;
readline.createInterface({ input: process.stdin }).on('line', line => {
    let m;
    try {
        m = JSON.parse(line);
    } catch {
        return;
    }
    if (m.type !== 'user') return;
    const text = (m.message?.content ?? []).map(b => b.text ?? '').join('\n');
    if (root)
        fs.appendFileSync(
            path.join(root, 'fixture-chat-calls.jsonl'),
            JSON.stringify({
                args: process.argv.slice(2),
                cwd: process.cwd(),
                memoryOff: process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY ?? null,
                configDir: process.env.CLAUDE_CONFIG_DIR ?? null,
                resume: resume ?? null,
                text,
            }) + '\n',
        );
    send({ type: 'system', subtype: 'init', session_id: session, model: 'fixture' });
    const news = text.split('\n## New since you last spoke\n')[1]?.split('\n---\n')[0] ?? '',
        last =
            news
                .split('\n')
                .filter(l => l.startsWith('[User] '))
                .at(-1)
                ?.slice(7) ?? '';
    if (news.includes('[[fake:limit]]')) {
        send({
            type: 'rate_limit_event',
            rate_limit_info: {
                status: 'rejected',
                resetsAt: Math.floor(Date.now() / 1000) + 3600,
                unifiedWindows: {},
            },
        });
        send({
            type: 'result',
            subtype: 'error_during_execution',
            is_error: true,
            session_id: session,
            result: 'usage limit reached',
            usage: { input_tokens: 0, output_tokens: 0 },
        });
        return;
    }
    if (news.includes('[[fake:crash]]')) process.exit(3);
    const delay = Number(process.env.COOPLAND_FAKE_CHAT_MS) || (news.includes('[[fake:slow]]') ? 1500 : 60);
    setTimeout(() => {
        const reply = last ? `${name} 收到：${last.slice(0, 60)}` : `${name} 想聊聊今天的天氣。`;
        send({
            type: 'assistant',
            session_id: session,
            parent_tool_use_id: null,
            message: { id: randomUUID(), role: 'assistant', content: [{ type: 'text', text: reply }] },
        });
        send({
            type: 'result',
            subtype: 'success',
            is_error: false,
            session_id: session,
            result: reply,
            total_cost_usd: 0.001,
            usage: {
                input_tokens: 1200,
                cache_read_input_tokens: 0,
                cache_creation_input_tokens: 0,
                output_tokens: 34,
            },
        });
    }, delay);
});
