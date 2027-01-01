import { beforeEach, expect, test, vi } from 'vitest';
import { Acp } from '../../src/main/providers/acp';
import { Claude } from '../../src/main/providers/claude';
import { Codex } from '../../src/main/providers/codex';
import { Normalizer } from '../../src/main/providers/normalize';
import type { Hooks, Run } from '../../src/main/providers/types';
import type { AcpInfo } from '../../src/shared/types';
import { tr } from '../../src/shared/i18n';

// Exercise real adapter handshakes and sends without starting a CLI.
const rpc = vi.fn(),
    write = vi.fn(),
    ask = vi.fn();
vi.mock('../../src/main/providers/wire', () => ({
    fake: () => true,
    command: () => ({ exe: 'mock', args: [], env: {} }),
    stopTree: () => {},
    Wire: class {
        rpc = rpc;
        write = write;
        ask = ask;
        raw: unknown;
        constructor(...args: unknown[]) {
            this.raw = args[4];
        }
    },
}));

const hooks: Hooks = { raw: vi.fn(), models: vi.fn(), save: vi.fn() };
const catalog = vi.fn();
const image = { name: 'local-only.png', mime: 'image/png', data: 'YWJj' } as const;
const input = { type: 'text', text: 'Describe this' };
function run(provider: Run['island']['provider'], pictures = true) {
    return {
        thread: { id: 'thread' },
        cwd: process.cwd(),
        island: { id: 'island', args: [], provider },
        text: input.text,
        images: pictures ? [image] : undefined,
        n: { emit: vi.fn(), end: vi.fn() },
        accepted: vi.fn(),
        getMcp: vi.fn(),
        options: { permission: 'ask' },
    } as unknown as Run;
}
function acp() {
    const cached: AcpInfo = { models: [], modes: [], defaults: {}, cached: true, images: true };
    return new Acp(hooks, catalog, cached);
}
const replies: Record<string, unknown> = {};
beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(replies, {
        initialize: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } },
        'session/new': { sessionId: 'session', configOptions: [] },
        'session/prompt': { stopReason: 'end_turn' },
        'thread/start': { thread: { id: 'session' } },
        'collaborationMode/list': { data: [] },
        'model/list': {
            data: [
                { model: 'vision', isDefault: true, inputModalities: ['text', 'image'] },
                { model: 'text', inputModalities: ['text'] },
                { model: 'legacy' },
            ],
        },
        'turn/start': { turn: { id: 'turn' } },
    });
    rpc.mockImplementation(async (_id, method, _params, ack) => {
        const result = replies[method];
        ack?.(!(result instanceof Error));
        if (result instanceof Error) throw result;
        return result;
    });
    ask.mockResolvedValue({ response: { models: [] } });
});
const params = (method: string) => rpc.mock.calls.find(c => c[1] === method)?.[2];

test.each([true, false])('Codex turn/start uses a data URL, only for pictures=%s', async pictures => {
    const r = run('codex', pictures);
    await new Codex(hooks).send(r);
    expect(params('turn/start').input).toEqual([
        { ...input, text_elements: [] },
        ...(pictures ? [{ type: 'image', url: 'data:image/png;base64,YWJj' }] : []),
    ]);
    expect(r.accepted).toHaveBeenCalledOnce();
    expect(hooks.models).toHaveBeenCalledWith(
        'island',
        [
            expect.objectContaining({ model: 'vision', images: true }),
            expect.objectContaining({ model: 'text', images: false }),
            expect.not.objectContaining({ images: expect.anything() }),
        ],
        [],
    );
});

test.each([true, false])('Claude stream-json adds source blocks only for pictures=%s', async pictures => {
    const r = run('claude', pictures),
        provider = new Claude(hooks);
    await provider.send(r);
    expect(write.mock.calls[0][1].message).toEqual({
        role: 'user',
        content: [
            input,
            ...(pictures
                ? [{ type: 'image', source: { type: 'base64', media_type: image.mime, data: image.data } }]
                : []),
        ],
    });
    provider.wire!.raw('thread', 'in', { type: 'system', subtype: 'init' });
    expect(r.accepted).toHaveBeenCalledTimes(pictures ? 0 : 1);
    provider.wire!.raw('thread', 'in', { type: 'assistant', message: { model: 'vision' } });
    expect(r.accepted).toHaveBeenCalledOnce();
});

test('a live text-only model blocks an image before a Codex or Claude user message', async () => {
    const r = run('codex');
    r.options.model = 'text';
    await expect(new Codex(hooks).send(r)).rejects.toThrow(tr('attach.unsupported'));
    expect(params('turn/start')).toBeUndefined();
    ask.mockResolvedValue({ response: { models: [{ value: 'default', inputModalities: ['text'] }] } });
    await expect(new Claude(hooks).send(run('claude'))).rejects.toThrow(tr('attach.unsupported'));
    expect(write.mock.calls.some(c => c[1].type === 'user')).toBe(false);
});

test.each([undefined, false, 'true'])(
    'ACP requires explicit boolean image support, not %s or cached support',
    async value => {
        replies.initialize = {
            protocolVersion: 1,
            agentCapabilities: { promptCapabilities: { image: value } },
        };
        const r = run('acp');
        await acp().send(r);
        expect(r.n.end).toHaveBeenCalledWith(
            'failed',
            expect.objectContaining({ code: 'attach.unsupported' }),
            'other',
        );
        expect(r.getMcp).not.toHaveBeenCalled();
        expect(r.accepted).not.toHaveBeenCalled();
        expect(catalog).toHaveBeenCalledWith(expect.objectContaining({ images: false }));
        expect(rpc.mock.calls.map(c => c[1])).toEqual(['initialize']);
    },
);

test.each([true, false])('ACP prompt uses inline data only for pictures=%s', async pictures => {
    if (!pictures) replies.initialize = { protocolVersion: 1 };
    const r = run('acp', pictures);
    await acp().send(r);
    expect(params('session/prompt')).toEqual({
        sessionId: 'session',
        prompt: [input, ...(pictures ? [{ type: 'image', mimeType: image.mime, data: image.data }] : [])],
    });
    expect(catalog).toHaveBeenLastCalledWith(expect.objectContaining({ images: pictures }));
    expect(r.accepted).toHaveBeenCalledOnce();
});

test('ACP does not fall back to plain text if the selected model or RPC refuses images', async () => {
    replies['session/new'] = {
        sessionId: 'session',
        configOptions: [
            { id: 'model', currentValue: 'text', options: [{ value: 'text', inputModalities: ['text'] }] },
        ],
    };
    const r = run('acp');
    await acp().send(r);
    expect(params('session/prompt')).toBeUndefined();
    expect(r.accepted).not.toHaveBeenCalled();
    expect(r.n.end).toHaveBeenCalledWith(
        'failed',
        expect.objectContaining({ code: 'attach.unsupported' }),
        'other',
    );

    replies['session/new'] = { sessionId: 'session' };
    replies['session/prompt'] = Error('unsupported image');
    const refused = run('acp');
    await acp().send(refused);
    expect(rpc.mock.calls.filter(c => c[1] === 'session/prompt')).toHaveLength(1);
    expect(refused.accepted).not.toHaveBeenCalled();
});

test('Claude image tool results finish without filling the tool log with base64', () => {
    const emit = vi.fn();
    const n = new Normalizer(emit, 'claude');
    const block = { type: 'image', source: { type: 'base64', media_type: image.mime, data: image.data } };
    n.claude({
        type: 'user',
        message: {
            content: [
                { type: 'tool_result', tool_use_id: 'read', content: [block] },
                { type: 'tool_result', tool_use_id: 'mixed', content: [block, input] },
            ],
        },
    });
    expect(emit.mock.calls.filter(c => c[0] === 'tool.done')).toHaveLength(2);
    expect(emit.mock.calls.filter(c => c[0] === 'tool.output')).toEqual([
        ['tool.output', expect.objectContaining({ id: 'mixed', text: input.text })],
    ]);
    n.end('failed', 'Invalid block: ' + JSON.stringify(block));
    expect(JSON.stringify(emit.mock.calls)).not.toContain(image.data);
});

import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { runAcpChat, runCodexChat, runChat } from '../../src/main/group-chat';
const childSpawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async importOriginal => ({
    ...(await importOriginal<typeof import('node:child_process')>()),
    spawn: childSpawn,
}));
function discussionWire() {
    const calls: any[] = [];
    childSpawn.mockImplementation(() => {
        const stdin = new PassThrough(),
            stdout = new PassThrough(),
            stderr = new PassThrough();
        const emit = (message: object) => stdout.write(JSON.stringify(message) + '\n');
        stdin.on('data', line => {
            const m = JSON.parse(String(line));
            calls.push(m);
            if (m.type === 'user') emit({ type: 'result', subtype: 'success', result: 'ok' });
            if (m.id != null) emit({ id: m.id, result: replies[m.method] });
            if (m.method === 'turn/start')
                emit({ method: 'turn/completed', params: { turn: { status: 'completed' } } });
        });
        return Object.assign(new EventEmitter(), { stdin, stdout, stderr });
    });
    return calls;
}
test('discussion transports include actual image blocks, never a filename, path or model substitution', async () => {
    const calls = discussionWire(),
        cwd = process.cwd(),
        options = { system: 'Discuss' },
        config = { images: [image], strict: true, timeoutMs: 1000 };
    await runChat(run('claude').island, [], cwd, 'topic', config);
    await runCodexChat(run('codex').island, options, cwd, 'topic', config);
    await runAcpChat(run('acp').island, options, cwd, 'topic', config);
    expect(calls.find(m => m.type === 'user').message.content[1]).toEqual({
        type: 'image',
        source: { type: 'base64', media_type: image.mime, data: image.data },
    });
    expect(calls.find(m => m.method === 'turn/start').params.input[1]).toEqual({
        type: 'image',
        url: 'data:image/png;base64,YWJj',
    });
    expect(calls.find(m => m.method === 'session/prompt').params.prompt[1]).toEqual({
        type: 'image',
        mimeType: image.mime,
        data: image.data,
    });
    expect(JSON.stringify(calls)).not.toContain(image.name);
});
test.each([false, undefined, 'true'])(
    'ACP discussion rejects image capability %s before opening a session',
    async value => {
        const calls = discussionWire();
        replies.initialize = {
            protocolVersion: 1,
            agentCapabilities: { promptCapabilities: { image: value } },
        };
        const result = await runAcpChat(run('acp').island, { system: 'Discuss' }, process.cwd(), 'topic', {
            images: [image],
            timeoutMs: 1000,
        });
        expect(result.error).toBe('image');
        expect(calls.map(m => m.method)).toEqual(['initialize']);
    },
);
test('an ACP seat cannot use another model or ignore the selected model modalities', async () => {
    const calls = discussionWire();
    replies['session/new'] = {
        sessionId: 'session',
        configOptions: [
            {
                id: 'model',
                category: 'model',
                type: 'select',
                currentValue: 'text',
                options: [{ value: 'text', name: 'Text', inputModalities: ['text'] }],
            },
        ],
    };
    const turn = (model: string) =>
        runAcpChat(run('acp').island, { system: 'Discuss', model }, process.cwd(), 'topic', {
            images: [image],
            strict: true,
            timeoutMs: 1000,
        });
    expect((await turn('vision')).modelUnavailable).toBe(true);
    expect((await turn('text')).error).toBe('image');
    expect(calls.some(m => m.method === 'session/prompt')).toBe(false);
});
