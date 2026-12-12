import fs from 'node:fs';
import path from 'node:path';
import { request } from 'node:http';
import { afterEach, expect, test, vi } from 'vitest';
import { Store } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { summary, userMessages, tail } from '../../src/main/relay';
import type { Endpoint } from '../../src/main/collab-mcp';
import { t, language } from '../../src/shared/i18n';
import { tempDir } from '../fixtures/temp-dir';

// B: what a handoff carries, and the read-only tool that lets the next island look back.
const services: Service[] = [];
afterEach(() => {
    for (const s of services.splice(0)) s.close();
    vi.unstubAllEnvs();
});
const post = (e: Endpoint, body: unknown) =>
    new Promise<any>((resolve, reject) => {
        const q = request(e.url, { method: 'POST', headers: { Authorization: 'Bearer ' + e.token } }, r => {
            let data = '';
            r.on('data', b => (data += b));
            r.on('end', () => resolve(JSON.parse(data)));
        });
        q.on('error', reject);
        q.end(JSON.stringify(body));
    });
const tr = (k: string, a?: Record<string, string | number>) => t(language(), k, a);
const testOutput =
    Array.from({ length: 60 }, (_, n) => `line ${n + 1}`).join('\n') +
    '\n\x1b[31mFAIL\x1b[0m src/add.test.ts > adds';

function setup() {
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    const root = tempDir(path.resolve('.cache/test/handoff-')),
        cwd = path.join(root, 'project');
    fs.mkdirSync(cwd);
    vi.stubEnv('COOPLAND_DATA', root);
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    const s = new Service(db, () => {});
    services.push(s);
    const project = s.project(cwd),
        [codex] = db.settings.islands;
    // A turn that never ends on its own, so the destination is the calling turn for the tool.
    s.pool.set(codex.id, { async send() {}, async stop() {}, close() {} } as never);
    return { s, db, project, codex };
}
// A source conversation: eight short messages, a correction while a turn ran, a failed test and a failed verification.
function source(s: Service, id: string) {
    const add = (turn: string, kind: Parameters<Service['db']['add']>[2], data: any) =>
        s.db.add(id, turn, kind, data);
    for (let n = 1; n <= 8; n++) {
        const turn = 'u' + n;
        add(turn, 'turn.started', {});
        add(turn, 'message.done', { role: 'user', id: 'prompt', text: 'message ' + n });
        add(turn, 'message.done', { role: 'assistant', id: 'a' + n, text: 'reply ' + n });
        add(turn, 'turn.ended', { status: 'completed' });
    }
    add('t9', 'turn.started', {});
    add('t9', 'message.done', { role: 'user', id: 'prompt', text: 'do not touch src/legacy.ts' });
    add('t9', 'steer', { id: 's1', text: 'use vitest for the tests', state: 'sent' });
    add('t9', 'steer', { id: 's1', text: 'use vitest for the tests', state: 'accepted' });
    add('t9', 'tool.started', { id: 'c1', type: 'command', target: 'npm run lint' });
    add('t9', 'tool.done', {
        id: 'c1',
        type: 'command',
        target: 'npm run lint',
        exitCode: 2,
        output: 'lint error',
    });
    add('t9', 'tool.started', { id: 'c2', type: 'command', target: 'npm test' });
    add('t9', 'tool.output', { id: 'c2', text: testOutput });
    add('t9', 'tool.done', { id: 'c2', type: 'command', target: 'npm test', exitCode: 1 });
    add('t9', 'tool.started', { id: 'c3', type: 'command', target: 'npm run lint' });
    add('t9', 'tool.done', { id: 'c3', type: 'command', target: 'npm run lint', exitCode: 0 });
    add('t9', 'message.done', { role: 'assistant', id: 'a9', text: 'the add test fails' });
    add('t9', 'verify', {
        id: 'v1',
        status: 'failed',
        command: 'npm test',
        exitCode: 1,
        ms: 2000,
        at: 1,
        auto: true,
        output: 'FAIL from verification',
    });
    add('t9', 'turn.ended', { status: 'failed' });
}

test('B: the handoff carries every message of yours, corrections made mid-turn, and the last lines of failed commands', () => {
    const { s, project, codex } = setup(),
        a = s.thread(s.create(project, codex.id));
    source(s, a.id);
    const text = s.relayDraft(a.id).text;
    for (let n = 1; n <= 8; n++) expect(text).toContain('message ' + n); // the old handoff dropped message 2 and 3
    expect(text).toContain('do not touch src/legacy.ts');
    expect(text).toContain('use vitest for the tests');
    expect(text.split('use vitest for the tests')).toHaveLength(2); // one steer, recorded twice, is listed once
    expect(text).toContain(tr('relay.failedOutput'));
    expect(text).toContain(tr('relay.failedCommand', { command: 'npm test', code: 1 }) + '\n```\nline 22\n');
    expect(text).toContain('FAIL src/add.test.ts > adds\n```');
    expect(text).not.toContain('line 21\n'); // only the last 40 lines
    expect(text).not.toContain('\x1b[');
    expect(text.slice(text.indexOf(tr('relay.failedOutput')))).not.toContain('npm run lint'); // it passed later
    expect(text).toContain('FAIL from verification');
    expect(text).toContain(tr('relay.readSource'));
});

test('B: past the budget the middle messages are left out and counted; a task handoff adds only your mid-turn words', () => {
    const many = Array.from({ length: 30 }, (_, n) => `m${n}:` + 'x'.repeat(900));
    const kept = userMessages(many);
    expect(kept[0]).toBe(many[0]);
    expect(kept.at(-1)).toBe(many[29]);
    expect(kept[1]).toBe(tr('relay.omittedMessages', { count: 31 - kept.length }));
    expect(kept.join('').length).toBeLessThan(13000);
    expect(userMessages(['a', 'b'])).toEqual(['a', 'b']);
    expect(tail('a\n\x1b[32mb\x1b[0m\r\nc\n\n', 2)).toBe('b\nc');
    const { s, project, codex } = setup(),
        th = s.thread(s.create(project, codex.id));
    const rows = [
        ['message.done', { role: 'user', text: 'CoopLand assignment prompt' }],
        ['steer', { id: 's', text: 'keep the API', state: 'accepted' }],
        ['turn.ended', { status: 'failed' }],
    ].map(([kind, data], seq) => ({ kind, data, at: 1, seq, threadId: th.id, turnId: 't' })) as never;
    const text = summary(th, 'island', rows, ['Task goal', 'Assignment brief'], [], '');
    expect(text).toContain('Task goal\nAssignment brief\n' + tr('relay.userNotes') + '\nkeep the API');
    expect(text).not.toContain('CoopLand assignment prompt');
});

test('B: only a relay destination lists coopland_read_source; it reads the source oldest first, in pages, read-only', async () => {
    const { s, db, project, codex } = setup(),
        a = s.thread(s.create(project, codex.id)),
        other = s.thread(s.create(project, codex.id));
    source(s, a.id);
    s.settings({ ...db.settings, collab: { ...s.collab.cfg, enabled: false } });
    expect(await s.collab.endpoint(a.id)).toBeUndefined(); // collaboration off and not a relay destination: no MCP at all
    const b = s.relay(a.id, codex.id, s.relayDraft(a.id).text, a.options);
    expect(s.active.has(b)).toBe(true);
    const e = (await s.collab.endpoint(b))!,
        rpc = (method: string, params?: unknown) => post(e, { jsonrpc: '2.0', id: 1, method, params });
    expect((await rpc('tools/list')).result.tools.map((x: { name: string }) => x.name)).toEqual([
        'coopland_read_source',
    ]);
    const read = async (args: unknown) =>
        JSON.parse(
            (await rpc('tools/call', { name: 'coopland_read_source', arguments: args })).result.content[0]
                .text,
        );
    const all = await read({ from: 0, count: 50 });
    expect(all.next).toBeNull();
    expect(all.total).toBe(all.entries.length);
    expect(all.entries.slice(0, 4).map((x: any) => [x.kind, x.text])).toEqual([
        ['user', 'message 1'],
        ['assistant', 'reply 1'],
        ['turn', 'completed'],
        ['user', 'message 2'],
    ]);
    const test = all.entries.find((x: any) => x.kind === 'command' && x.text === 'npm test');
    expect(test).toMatchObject({ exitCode: 1 });
    expect(test.output).toContain('FAIL src/add.test.ts > adds');
    expect(all.entries.filter((x: any) => x.text === 'use vitest for the tests')).toHaveLength(1);
    expect(all.entries.find((x: any) => x.kind === 'verify').output).toBe('FAIL from verification');
    const page = await read({ from: 2, count: 2 });
    expect([page.entries.map((x: any) => x.n), page.next]).toEqual([[2, 3], 4]);
    const before = JSON.stringify(s.db.logs[a.id]);
    await read({});
    expect(JSON.stringify(s.db.logs[a.id])).toBe(before);
    expect(
        (await rpc('tools/call', { name: 'coopland_read_source', arguments: { count: 51 } })).result.isError,
    ).toBe(true);
    // With collaboration on, other conversations keep their eight tools and cannot read anyone's source.
    s.settings({ ...db.settings, collab: { ...s.collab.cfg, enabled: true } });
    expect((await rpc('tools/list')).result.tools).toHaveLength(9);
    s.send(other.id, 'Plan', other.options);
    const o = (await s.collab.endpoint(other.id))!,
        list = await post(o, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(list.result.tools.map((x: { name: string }) => x.name)).not.toContain('coopland_read_source');
    expect(list.result.tools).toHaveLength(8);
    const denied = await post(o, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'coopland_read_source', arguments: {} },
    });
    expect(denied.result).toMatchObject({ isError: true });
});
