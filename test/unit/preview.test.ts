import { expect, test, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { preview } from '../../src/main/preview';
import { tempDir } from '../fixtures/temp-dir';
import { Normalizer } from '../../src/main/providers/normalize';
import type { Preview } from '../../src/shared/flow';
const cwd = 'C:\\work',
    p = 'C:\\work\\a.txt',
    one = (name: string, v: unknown) => preview(name, v, cwd)!.files[0];
test('reconstructs edits entirely from protocol arguments', () => {
    const deny = () => {
        throw Error('Unexpected filesystem read');
    };
    const guards = [
        vi.spyOn(fs, 'readFileSync').mockImplementation(deny),
        vi.spyOn(fs, 'statSync').mockImplementation(deny),
        vi.spyOn(fs, 'realpathSync').mockImplementation(deny),
        vi.spyOn(fs.promises, 'readFile').mockImplementation(deny),
    ];
    try {
        expect(one('Write', { file_path: p, content: 'a\nb\n' })).toEqual({
            path: 'a.txt',
            kind: 'write',
            lines: [
                { t: '+', s: 'a' },
                { t: '+', s: 'b' },
            ],
        });
        expect(
            one('Edit', { file_path: p, old_string: 'a', new_string: 'b', replace_all: true }),
        ).toMatchObject({
            kind: 'update',
            note: 'replaceAll',
            lines: [
                { t: '-', s: 'a' },
                { t: '+', s: 'b' },
            ],
        });
        expect(
            one('MultiEdit', {
                file_path: p,
                edits: [{ old_string: 'a', new_string: 'b' }, { new_string: 'c' }],
            }).lines.map(l => l.t),
        ).toEqual(['-', '+', '@', '+']);
        expect(one('NotebookEdit', { notebook_path: p, new_source: 'c' })).toMatchObject({
            note: 'notebook',
            lines: [{ t: '+', s: 'c' }],
        });
        const change = (type: string, diff: string, move_path?: string) =>
            one('fileChange', { changes: [{ path: p, kind: { type, move_path }, diff }] });
        expect(change('add', '+++').lines).toEqual([{ t: '+', s: '+++' }]);
        expect(change('delete', '---').lines).toEqual([{ t: '-', s: '---' }]);
        expect(change('update', '@@ here\n-a\n+b\n c', 'b.txt')).toMatchObject({
            kind: 'move',
            movePath: 'b.txt',
            lines: [
                { t: '@', s: '@ here' },
                { t: '-', s: 'a' },
                { t: '+', s: 'b' },
                { t: ' ', s: 'c' },
            ],
        });
        expect(
            preview(
                'acp',
                {
                    content: [
                        { type: 'diff', path: p, newText: 'hello' },
                        { type: 'diff', path: p, oldText: '', newText: 'hi' },
                    ],
                },
                cwd,
            )?.files.map(f => f.kind),
        ).toEqual(['add', 'update']);
    } finally {
        guards.forEach(g => g.mockRestore());
    }
});
test('clips by UTF-8 bytes, line count and line length; NUL suppresses the whole file', () => {
    const write = (content: string) => one('Write', { file_path: p, content });
    expect(write('z'.repeat(700))).toMatchObject({ truncated: true, lines: [{ s: 'z'.repeat(500) }] });
    expect(write('x\n'.repeat(401)).lines).toHaveLength(400);
    expect(write('ok\n\0')).toMatchObject({ note: 'binary', lines: [] });
    const v = preview(
        'acp',
        {
            content: Array.from({ length: 5 }, () => ({
                type: 'diff',
                path: p,
                newText: ('★'.repeat(500) + '\n').repeat(100),
            })),
        },
        cwd,
    )!;
    expect(v.truncated).toBe(true);
    const sizes = v.files.map(f => f.lines.reduce((a, l) => a + Buffer.byteLength(l.s) + 2, 0));
    expect(Math.max(...sizes)).toBeLessThanOrEqual(32768);
    expect(sizes.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(65536);
});
test.each(['claude', 'codex'] as const)(
    '%s recorded inputs produce Write/add and Edit/update in protocol order',
    provider => {
        const file = provider === 'claude' ? 'claude-stream-edit' : 'codex-appserver-edit';
        const frames = fs
            .readFileSync(path.resolve('test/fixtures/cli-samples', file + '.jsonl'), 'utf8')
            .trim()
            .split(/\r?\n/)
            .map(x => JSON.parse(x));
        const seen = new Map<string, Preview>();
        let approvals = 0;
        const n = new Normalizer((kind, d) => {
            if (kind === 'tool.started' && d.preview) seen.set(d.id, d.preview);
        }, provider);
        for (const { dir, msg } of frames) {
            if (dir !== 'in') continue;
            n[provider](msg);
            if (msg.request?.subtype === 'can_use_tool') {
                expect(seen.get(msg.request.tool_use_id)).toBeDefined();
                approvals++;
            }
        }
        const files = [...seen.values()].flatMap(v => v.files);
        expect(files.map(f => f.kind)).toEqual([provider === 'claude' ? 'write' : 'add', 'update']);
        expect(files[0].lines).toContainEqual({ t: '+', s: 'alpha' });
        expect(files[1].lines).toEqual(
            expect.arrayContaining([
                { t: '-', s: 'alpha' },
                { t: '+', s: 'beta' },
            ]),
        );
        if (provider === 'claude') expect(approvals).toBe(2);
    },
);

test('partial ACP tool updates retain their diff for a later permission request', async () => {
    const { AcpTurn } = await import('../../src/main/providers/acp-turn');
    const emit = vi.fn(),
        turn = new AcpTurn(new Normalizer(emit, 'i', undefined, 0, cwd));
    turn.update({ sessionUpdate: 'tool_call', toolCallId: 'a', kind: 'edit' });
    turn.update({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'a',
        content: [{ type: 'diff', path: '/C:/work/a.txt', oldText: 'alpha', newText: 'beta' }],
    });
    expect(emit.mock.calls.at(-1)).toMatchObject([
        'tool.updated',
        {
            preview: {
                files: [
                    {
                        path: 'a.txt',
                        lines: [
                            { t: '-', s: 'alpha' },
                            { t: '+', s: 'beta' },
                        ],
                    },
                ],
            },
        },
    ]);
    expect(turn.permissionTool({ toolCallId: 'a' }).preview).toEqual(emit.mock.calls.at(-1)![1].preview);
});

test('fake replay pauses for both Claude edits with preview data already present', async () => {
    const { Service } = await import('../../src/main/service'),
        { Store } = await import('../../src/main/store');
    const root = tempDir(path.resolve('.cache/test/flow-replay-')),
        cwd = path.join(root, 'project');
    fs.mkdirSync(cwd);
    vi.stubEnv('COOPLAND_DATA', root);
    const db = new Store(root),
        s = new Service(db, () => {});
    try {
        db.settings.checkpoints.enabled = false;
        const t = s.thread(s.create(s.project(cwd), db.settings.islands[1].id));
        s.send(t.id, '[[fake:preview]]', t.options);
        for (const kind of ['write', 'update']) {
            await vi.waitFor(() => expect(s.active.get(t.id)?.approvals.size).toBe(1), { timeout: 10000 });
            const req = db.logs[t.id].filter(e => e.kind === 'approval.requested').at(-1)!;
            const f = req.data.preview.files[0];
            expect(f).toMatchObject({ kind, path: 'notes.txt' });
            expect(
                db.logs[t.id].some(
                    e =>
                        e.kind === 'tool.started' &&
                        e.seq < req.seq &&
                        e.data.preview?.files[0].kind === kind,
                ),
            ).toBe(true);
            s.decide(t.id, req.data.id, 'allow');
        }
        await vi.waitFor(() => expect(s.active.size).toBe(0));
        expect(fs.readFileSync(path.join(cwd, 'notes.txt'), 'utf8')).toBe('beta\n');
    } finally {
        s.close();
        vi.unstubAllEnvs();
    }
    // Its own waits allow 10 s per edit; under the 5 s default a slow CI machine ended the test while the fake CLI
    // still ran, and the folder cleanup then broke its last writes.
}, 60000);
