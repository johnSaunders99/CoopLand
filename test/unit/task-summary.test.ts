import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as transport from '../../src/main/group-chat';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { parseSummary, summaryContext } from '../../src/main/task-summary';
import { tr } from '../../src/shared/i18n';
import type { SummaryRequest } from '../../src/shared/tasks';
import type { Thread } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

const result = {
    title: 'Restore controls',
    goal: 'Show access options',
    completed: 'Unit tests passed',
    pending: 'Check the desktop UI',
    acceptance: 'Options survive restart',
};
const response = {
    text: JSON.stringify(result),
    limit: false,
    usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 },
};
let s: Service, chat: Thread, root: string;
function request(): SummaryRequest {
    return {
        thread: chat.id,
        request: uuid(),
        consent: true,
        island: chat.island,
        model: chat.options.model,
        through: s.db.logs[chat.id].at(-1)!.seq,
    };
}
function calls() {
    return fs
        .readFileSync(path.join(root, 'fixture-chat-calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map(v => JSON.parse(v));
}
beforeEach(() => {
    root = tempDir(path.resolve('.cache/test/task-summary-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_FAKE', '1');
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    s = new Service(db, () => {});
    const folder = path.join(root, 'project');
    fs.mkdirSync(folder);
    chat = s.thread(
        s.create(s.project(folder), db.settings.islands[1].id, {
            model: 'selected',
            permission: 'full',
            effort: '',
        }),
    );
    chat.remote = uuid();
    const turn = uuid();
    db.add(chat.id, turn, 'turn.started', {});
    db.add(chat.id, turn, 'message.done', { role: 'user', text: 'Restore access settings' });
    db.add(chat.id, turn, 'tool.output', { text: 'private tool output' });
    db.add(chat.id, turn, 'message.done', { role: 'assistant', parent: 'child', text: 'private worker' });
    db.add(chat.id, turn, 'steer', { text: 'Preserve overrides' });
    db.add(chat.id, turn, 'message.done', {
        role: 'assistant',
        text: 'Unit tests passed; desktop not checked',
    });
    db.add(chat.id, turn, 'turn.ended', { status: 'completed' });
    db.add(chat.id, uuid(), 'message.done', { role: 'user', text: 'OK' });
});
afterEach(() => {
    s.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

test('bounded context uses top-level discussion and corrections, not automatic messages or incomplete responses', () => {
    const rows = s.db.logs[chat.id];
    s.db.add(chat.id, uuid(), 'message.done', { role: 'assistant', text: 'unfinished' });
    s.db.add(chat.id, uuid(), 'message.done', { role: 'user', auto: 'relay', text: 'automatic' });
    s.db.add(chat.id, uuid(), 'message.done', {
        role: 'user',
        text: 'Keep defaults\n~~~\nfile contents\n~~~',
    });
    s.db.add(chat.id, uuid(), 'work.updated', {
        worker: 'a',
        workerStatus: 'completed',
        title: 'Setup',
        verify: { status: 'failed' },
        outputTail: 'private output',
    });
    const prompt = summaryContext(rows);
    expect(JSON.parse(prompt).workers).toEqual([
        { title: 'Setup', status: 'completed', verification: 'failed' },
    ]);
    expect(prompt).not.toContain('private');
    expect(JSON.parse(prompt).messages.map((m: { text: string }) => m.text)).toEqual([
        'Restore access settings',
        'Preserve overrides',
        'Unit tests passed; desktop not checked',
        'OK',
        'Keep defaults',
    ]);
    for (let i = 0; i < 50; i++)
        s.db.add(chat.id, uuid(), 'message.done', { role: 'user', text: 'a'.repeat(8000) });
    expect(summaryContext(rows).length).toBeLessThan(19000);
});
test('only usable five-field JSON can update the form', () => {
    expect(parseSummary('```json\n' + response.text + '\n```')).toEqual(result);
    for (const invalid of [
        null,
        { assignments: [] },
        { ...result, title: ' ' },
        { ...result, pending: [] },
        { ...result, goal: 'a'.repeat(32000) },
        { ...result, title: 'a'.repeat(101) },
    ])
        expect(() => parseSummary(JSON.stringify(invalid))).toThrow(tr('promote.failed'));
});
test('no provider call without current consent, source, model and idle state', async () => {
    const run = vi.spyOn(transport, 'runChat').mockResolvedValue(response);
    for (const patch of [
        { consent: false },
        { island: uuid() },
        { model: 'fallback' },
        { through: 0 },
        { request: '' },
    ])
        await expect(s.summaries.generate({ ...request(), ...patch } as SummaryRequest)).rejects.toThrow();
    chat.relayTo = uuid();
    await expect(s.summaries.generate(request())).rejects.toThrow();
    delete chat.relayTo;
    s.preparing.set(chat.id, new AbortController());
    await expect(s.summaries.generate(request())).rejects.toThrow('THREAD_BUSY');
    s.preparing.clear();
    vi.spyOn(s.council, 'running').mockReturnValueOnce(true);
    await expect(s.summaries.generate(request())).rejects.toThrow();
    vi.spyOn(s.limits, 'executionHeld').mockReturnValueOnce(true);
    await expect(s.summaries.generate(request())).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
    await expect(s.summaries.generate(request())).resolves.toEqual(result);
    expect(run).toHaveBeenCalledTimes(1);
    expect(s.tasks.tasks).toHaveLength(0);
});
test('late reply after cancellation or a new pending receipt cannot win over retry or create a task', async () => {
    let finish!: (answer: transport.ChatTurn) => void;
    const stop = vi.fn();
    const run = vi.spyOn(transport, 'runChat').mockImplementationOnce(
        (_, _args, _cwd, _prompt, o) =>
            new Promise(resolve => {
                o!.live!.stop = stop;
                finish = resolve;
            }),
    );
    const a = request();
    const first = s.summaries.generate(a);
    await expect(s.summaries.generate(request())).rejects.toThrow();
    expect(() =>
        s.tasks.command({ op: 'fromThread', thread: chat.id, title: 'Early', goal: 'Early' }),
    ).toThrow();
    s.summaries.cancel(a.request);
    expect(stop).toHaveBeenCalledOnce();
    run.mockResolvedValue(response);
    const second = s.summaries.generate(request());
    finish(response);
    await expect(first).rejects.toThrow();
    await expect(second).resolves.toEqual(result);
    const third = s.summaries.generate(request());
    s.db.state.receipts = [
        {
            id: uuid(),
            kind: 'worker',
            thread: chat.id,
            state: 'uncertain',
            createdAt: 1,
            updatedAt: 1,
            chars: 1,
            fingerprint: 'check',
        },
    ];
    await expect(third).rejects.toThrow('DELIVERY_PENDING');
    expect(s.tasks.tasks).toHaveLength(0);
    expect(s.summaries.running(chat.id)).toBe(false);
});
test.each(['claude', 'codex'] as const)(
    'fake %s isolates tools, session and quota; malformed output leaves manual creation available',
    async provider => {
        chat.island = s.db.settings.islands.find(i => i.provider === provider)!.id;
        const original = structuredClone(chat),
            log = structuredClone(s.db.logs[chat.id]);
        const quota = vi.spyOn(s, 'quota');
        const send = vi.spyOn(s, 'send');
        await expect(s.summaries.generate(request())).rejects.toThrow(tr('promote.failed'));
        expect(calls()).toHaveLength(1);
        const [call] = calls();
        expect(call.text).toContain('Restore access settings');
        expect(JSON.stringify(call.args)).not.toContain('Restore access settings');
        expect(call.cwd).not.toBe(s.db.state.projects[0].path);
        if (provider === 'claude') {
            expect(call.args).toEqual(
                expect.arrayContaining([
                    '--tools',
                    '',
                    '--safe-mode',
                    '--no-session-persistence',
                    '--model',
                    'selected',
                ]),
            );
            expect(call.resume).toBeNull();
        } else
            expect(call.start).toMatchObject({
                method: 'thread/start',
                params: {
                    ephemeral: true,
                    model: 'selected',
                    sandbox: 'read-only',
                    approvalPolicy: 'never',
                    config: { 'mcp_servers.fake_tools.enabled': false, 'features.shell_tool': false },
                },
            });
        expect(chat).toEqual(original);
        expect(s.db.logs[chat.id]).toEqual(log);
        expect(s.tasks.tasks).toHaveLength(0);
        s.tasks.command({ op: 'fromThread', thread: chat.id, title: 'Manual', goal: 'Keep controls' });
        expect(s.tasks.tasks[0].coordinator).toMatchObject({ thread: chat.id, options: original.options });
        expect(chat.remote).toBe(original.remote);
        expect(quota).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
    },
    10000,
);

test('fake ACP uses the entire account model ID, disables tools and rejects custom permission flags', async () => {
    const model = '["deepseek-account","deepseek-v4-pro"]';
    const island = {
        ...s.db.settings.islands[0],
        provider: 'acp' as const,
        preset: 'dsh',
        id: uuid(),
        model,
        args: ['--profile', 'acp'],
    };
    s.db.settings.islands.push(island);
    s.models[island.id] = [{ model, default: true, efforts: [] }];
    chat.island = island.id;
    chat.options.model = model;
    await expect(s.summaries.generate(request())).rejects.toThrow(tr('promote.failed'));
    const [call] = calls();
    expect(call).toMatchObject({ provider: 'acp', start: 'session/new', model });
    expect(call.patch.length).toBeGreaterThan(1);
    expect(call.patch.slice(1).every((p: { disabled: boolean }) => p.disabled)).toBe(true);
    island.args.push('--extra-permissions');
    await expect(s.summaries.generate(request())).rejects.toThrow();
    expect(calls()).toHaveLength(1);
});
