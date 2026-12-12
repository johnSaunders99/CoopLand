// F1 群聊島: an ACP chat member in simulation (12/11), Antigravity-like or, with `--profile` in its arguments,
// DeepSeek-Harness-like (grouped account models, no token counts, a --patch file). Answers initialize, session/new,
// session/resume, session/set_config_option and session/prompt, and records what it was given in
// COOPLAND_DATA/fixture-chat-calls.jsonl: arguments, folder, the patch file's content, how the session started, the model
// it was switched to, the prompt text, and whether a tool was cancelled or a permission declined. Sessions live in
// COOPLAND_DATA/fixture-acp-sessions.json (id -> member name), so a resumed id that was never started fails.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { randomUUID } from 'node:crypto';
const root = process.env.COOPLAND_DATA,
    send = m => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const args = process.argv.slice(2),
    dsh = args.includes('--profile'),
    at = args.indexOf('--patch'),
    patchFile = at >= 0 ? args[at + 1] : undefined;
const patch = patchFile ? JSON.parse(fs.readFileSync(patchFile, 'utf8')) : undefined;
const sessionsFile = root && path.join(root, 'fixture-acp-sessions.json');
const sessions = () => {
    try {
        return JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
    } catch {
        return {};
    }
};
const record = extra => {
    if (root)
        fs.appendFileSync(
            path.join(root, 'fixture-chat-calls.jsonl'),
            JSON.stringify({
                provider: 'acp',
                dsh,
                args,
                cwd: process.cwd(),
                ...(patch ? { patch } : {}),
                ...extra,
            }) + '\n',
        );
};
const models = dsh
    ? {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: '["deepseek-official","deepseek-v4-flash"]',
          options: [
              {
                  group: 'deepseek-official',
                  name: 'DeepSeek API',
                  options: [
                      { value: '["deepseek-official","deepseek-v4-flash"]', name: 'deepseek-v4-flash' },
                  ],
              },
              {
                  group: 'deepseek-account',
                  name: 'DeepSeek account',
                  options: [
                      { value: '["deepseek-account","deepseek-flash"]', name: 'deepseek-flash' },
                      { value: '["deepseek-account","deepseek-v4-pro"]', name: 'deepseek-v4-pro' },
                  ],
              },
          ],
      }
    : {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'gemini-4-neon',
          options: ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen'].map(value => ({
              value,
              name: value,
          })),
      };
// The thinking levels the real agy offers (agy-acp-approval sample); dsh offers none here.
const levels = dsh
    ? []
    : [
          {
              id: 'thought_level',
              name: 'Thinking Level',
              category: 'thought_level',
              type: 'select',
              currentValue: 'high',
              options: ['low', 'medium', 'high', 'xhigh'].map(value => ({ value, name: value })),
          },
      ];
let start,
    model,
    level,
    cancelled = false,
    promptId,
    permissionReply;
const nameIn = s => /You are ([^,\n]+),/.exec(s ?? '')?.[1]?.trim();
readline.createInterface({ input: process.stdin }).on('line', line => {
    let m;
    try {
        m = JSON.parse(line);
    } catch {
        return;
    }
    if (m.id != null && !m.method) {
        if (m.id === 'perm-1') permissionReply?.(m.result);
        return;
    }
    if (m.method === 'initialize')
        return send({
            id: m.id,
            result: {
                protocolVersion: 1,
                agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
                agentInfo: { name: dsh ? 'fake-dsh' : 'fake-agy', version: '1.0.0' },
            },
        });
    if (m.method === 'session/new') {
        const id = randomUUID();
        start = { method: m.method, params: m.params, id };
        return send({ id: m.id, result: { sessionId: id, configOptions: [models, ...levels] } });
    }
    if (m.method === 'session/resume' || m.method === 'session/load') {
        start = { method: m.method, params: m.params, id: m.params?.sessionId };
        if (!(m.params?.sessionId in sessions()))
            return send({ id: m.id, error: { code: -32002, message: 'session not found' } });
        return send({ id: m.id, result: { configOptions: [models, ...levels] } });
    }
    if (m.method === 'session/set_config_option' && m.params?.configId === 'thought_level') {
        level = m.params.value;
        return send({
            id: m.id,
            result: { configOptions: [models, ...levels.map(l => ({ ...l, currentValue: level }))] },
        });
    }
    if (m.method === 'session/set_config_option') {
        model = m.params?.value;
        return send({ id: m.id, result: { configOptions: [{ ...models, currentValue: model }, ...levels] } });
    }
    if (m.method === 'session/cancel') {
        cancelled = true;
        if (promptId != null) send({ id: promptId, result: { stopReason: 'cancelled' } });
        return;
    }
    if (m.method !== 'session/prompt') return;
    promptId = m.id;
    const sessionId = m.params.sessionId,
        text = (m.params.prompt ?? []).map(b => b.text ?? '').join('\n');
    const update = u => send({ method: 'session/update', params: { sessionId, update: u } });
    const name =
        nameIn(patch?.[0]?.config?.personaPrefix) ?? nameIn(text) ?? sessions()[sessionId] ?? 'Someone';
    if (sessionsFile) fs.writeFileSync(sessionsFile, JSON.stringify({ ...sessions(), [sessionId]: name }));
    const news = text.split('\n## New since you last spoke\n')[1]?.split('\n---\n')[0] ?? '',
        last =
            news
                .split('\n')
                .filter(l => l.startsWith('[User] '))
                .at(-1)
                ?.slice(7) ?? '';
    const base = {
        start: start?.method,
        sessionId,
        ...(model ? { model } : {}),
        ...(level ? { level } : {}),
        text,
    };
    if (news.includes('[[fake:crash]]')) {
        record(base);
        process.exit(3);
    }
    if (news.includes('[[fake:limit]]')) {
        record(base);
        return send({ id: m.id, error: { code: -32000, message: 'You have hit your quota limit.' } });
    }
    update({ sessionUpdate: 'usage_update', used: 2400, size: 1048576 });
    // [[fake:tool]]: the agent starts a command anyway; CoopLand should cancel the turn.
    if (news.includes('[[fake:tool]]')) {
        update({
            sessionUpdate: 'tool_call',
            toolCallId: 'call-1',
            title: 'dir',
            kind: 'execute',
            status: 'pending',
        });
        return setTimeout(() => {
            record({ ...base, cancelled });
            if (!cancelled) send({ id: m.id, result: { stopReason: 'end_turn' } });
        }, 300);
    }
    // [[fake:perm]]: the agent asks before a command; CoopLand should decline and cancel.
    if (news.includes('[[fake:perm]]')) {
        permissionReply = r =>
            setTimeout(() => {
                record({ ...base, permission: r, cancelled });
            }, 200);
        return send({
            id: 'perm-1',
            method: 'session/request_permission',
            params: {
                sessionId,
                toolCall: { toolCallId: 'call-2', title: 'dir', kind: 'execute' },
                options: [
                    { optionId: 'ok', name: 'Allow', kind: 'allow_once' },
                    { optionId: 'no', name: 'Reject', kind: 'reject_once' },
                ],
            },
        });
    }
    setTimeout(
        () => {
            record(base);
            const reply = last ? `${name} 收到：${last.slice(0, 60)}` : `${name} 想聊聊今天的天氣。`;
            update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking…' } });
            for (const part of [reply.slice(0, 4), reply.slice(4)])
                update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: part } });
            send({
                id: m.id,
                result: {
                    stopReason: 'end_turn',
                    ...(dsh
                        ? {}
                        : {
                              usage: {
                                  inputTokens: 900,
                                  outputTokens: 30,
                                  cachedReadTokens: 100,
                                  cachedWriteTokens: 0,
                                  thoughtTokens: 5,
                                  totalTokens: 1030,
                              },
                          }),
                },
            });
        },
        Number(process.env.COOPLAND_FAKE_CHAT_MS) || 60,
    );
});
