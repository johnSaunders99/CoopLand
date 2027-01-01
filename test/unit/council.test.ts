import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { CouncilStore } from '../../src/main/council-store';
import { claudeWorkerEnv, codexThreadConfig } from '../../src/main/collab-mcp';
import {
    type CouncilSetup,
    type Entry,
    parseProposal,
    parseReview,
    parseSynthesis,
} from '../../src/shared/council';
import { floatCard } from '../../src/shared/float';
import { tempDir } from '../fixtures/temp-dir';

const services = new Set<Service>();
afterEach(() => {
    for (const s of services) s.close();
    services.clear();
    vi.unstubAllEnvs();
});
function open(root: string) {
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    const s = new Service(db, () => {});
    services.add(s);
    return s;
}
function setup(fake = false) {
    const root = tempDir(path.resolve('.cache/test/council-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    vi.stubEnv('COOPLAND_FAKE', '1');
    const s = open(root);
    const [codex, claude] = s.db.settings.islands;
    const origin = s.create(s.project(root), codex.id);
    const seat = { island: codex.id, model: '', effort: '' };
    const round: CouncilSetup = {
        origin,
        question: 'Should we retry?',
        seats: [seat, { ...seat, island: fake ? claude.id : codex.id }],
        rounds: 2,
    };
    if (!fake) block(s, codex.id);
    return { root, s, origin, round, seat };
}
function block(s: Service, id: string) {
    s.pool.set(id, {
        async send() {},
        async stop(r) {
            r.n.end('interrupted');
        },
        close() {},
    });
}

function discussion(preset = 'antigravity') {
    const base = setup();
    const { s, root, origin } = base;
    const project = s.db.state.projects[0];
    project.path = path.join(root, 'private-project');
    project.extra = [path.join(root, 'private-extra')];
    fs.mkdirSync(project.path);
    fs.mkdirSync(project.extra[0]);
    const dsh = preset === 'dsh';
    const island = {
        ...s.db.settings.islands[0],
        id: uuid(),
        name: 'Guest',
        provider: 'acp' as const,
        preset,
        exe: path.join(root, 'fixture.exe'),
        model: dsh ? '["deepseek-account","deepseek-v4-pro"]' : 'gemini-4-neon',
        args: dsh ? ['--profile', 'acp'] : ['acp'],
        effort: '',
    };
    s.settings({ ...s.db.settings, islands: [...s.db.settings.islands, island] });
    if (!dsh)
        s.hooks.models(island.id, [
            {
                agentId: preset,
                model: island.model,
                default: true,
                efforts: ['low', 'medium', 'high', 'xhigh'],
                capabilities: { effort: { state: 'available', source: 'acp-config', at: Date.now() } },
            },
        ]);
    const seat = { island: island.id, model: island.model, effort: dsh ? '' : 'xhigh' };
    const setupSingle: CouncilSetup = {
        origin,
        mode: 'single',
        question: 'Please discuss.',
        seats: [seat],
        rounds: 1,
        textOnly: [island.id],
    };
    return { ...base, setupSingle, island };
}

test('custom ACP without catalog cannot request xhigh; review does not assume low', async () => {
    const { s, setupSingle, island, root } = discussion('custom-acp');
    delete s.models[island.id];
    await expect(s.council.command({ op: 'start', setup: setupSingle })).rejects.toThrow();
    expect(s.council.options(setupSingle.seats[0], true, setupSingle.textOnly).effort).toBe('');
    expect(fs.existsSync(path.join(root, 'fixture-chat-calls.jsonl'))).toBe(false);
    expect(s.db.state.threads).toHaveLength(1);
});

test.each(['antigravity', 'dsh', 'custom-acp'])(
    'ACP text seat: %s uses a separate chat, with no implicit access to a project',
    async preset => {
        const { s, root, origin, setupSingle, island } = discussion(preset);
        const start = (setup: CouncilSetup) => s.council.command({ op: 'start', setup });
        await expect(start({ ...setupSingle, textOnly: undefined })).rejects.toThrow();
        await expect(start({ ...setupSingle, textOnly: [uuid()] })).rejects.toThrow();
        await expect(
            s.council.command({
                op: 'start',
                setup: setupSingle,
                attachments: { files: [{ name: 'x.txt', text: 'not sent' }], images: [], confirm: '' },
            }),
        ).rejects.toThrow();
        expect(s.db.state.threads).toHaveLength(1);
        await start(setupSingle);
        const c = s.council.items[0];
        const thread = s.thread(c.entries[0].thread);
        expect(thread.workerAccess).toBe('ask');
        expect(s.collab.endpoint(thread.id)).toBeUndefined();
        expect(() => s.send(thread.id, 'new prompt', thread.options)).toThrow();
        await vi.waitFor(() => expect(c.phase).toBe('deciding'), { timeout: 7000 });
        expect(c.entries[0].status).toBe('completed');
        const call = JSON.parse(fs.readFileSync(path.join(root, 'fixture-chat-calls.jsonl'), 'utf8').trim());
        expect(call.start).toBe('session/new');
        expect(path.dirname(call.cwd)).toBe(fs.realpathSync.native(root));
        expect(JSON.stringify(call)).not.toMatch(
            /private-project|private-extra|Use the current project folder/,
        );
        expect(call.text).toContain('Never inspect folders');
        if (preset === 'dsh') {
            expect(call.model).toBe(island.model);
            expect(call.patch).toContainEqual({ id: 'tool-bash', disabled: true });
            expect(c.entries[0].tokens).toBe(0);
        } else {
            expect(call.level).toBe('xhigh');
            expect(s.db.logs[thread.id].find(e => e.kind === 'model')?.data).toMatchObject({
                name: island.model,
                effort: 'xhigh',
            });
            expect(c.entries[0].tokens).toBe(1030);
        }
        expect(s.db.logs[origin] ?? []).toHaveLength(0);
        expect(new CouncilStore(root).items[0].textOnly).toEqual([island.id]);
        expect(s.pool.has(thread.id)).toBe(false);
    },
);

test('ACP draft, blind review and synthesis each use a clean session and stop at the user decision', async () => {
    const { s, setupSingle, root } = discussion();
    const seat = setupSingle.seats[0];
    await s.council.command({
        op: 'start',
        setup: {
            ...setupSingle,
            mode: 'council',
            seats: [seat, seat],
            synthesis: seat,
        },
    });
    const c = s.council.items[0];
    await vi.waitFor(() => expect(c.phase).toBe('deciding'), { timeout: 9000 });
    expect(c.entries.map(e => e.step)).toEqual(['draft', 'draft', 'review', 'review', 'synthesis']);
    expect(c.decision).toBeUndefined();
    const calls = fs
        .readFileSync(path.join(root, 'fixture-chat-calls.jsonl'), 'utf8')
        .trim()
        .split(/\r?\n/)
        .map(line => JSON.parse(line));
    expect(calls).toHaveLength(5);
    expect(new Set(calls.map(c => c.cwd)).size).toBe(5);
    expect(calls.every(c => c.start === 'session/new')).toBe(true);
    expect(calls.slice(2, 4).map(c => c.level)).toEqual(['low', 'low']);
    expect(s.active.size).toBe(0);
}, 12000);

test('ACP discussion stops cleanly, and refuses to run inside an extra folder', async () => {
    const { s, root, setupSingle } = discussion();
    await s.council.command({ op: 'start', setup: setupSingle });
    const c = s.council.items[0];
    await s.council.command({ op: 'stop', id: c.id });
    expect(c.phase).toBe('stopped');
    expect(s.active.size).toBe(0);
    s.db.state.projects[0].extra = [root];
    await s.council.command({ op: 'start', setup: setupSingle });
    const next = s.council.items[1];
    await vi.waitFor(() => expect(next.phase).toBe('paused'));
    expect(next.entries[0].status).toBe('failed');
    expect(fs.existsSync(path.join(root, 'fixture-chat-calls.jsonl'))).toBe(false);
});
async function settle(s: Service, e: Entry, ok = true) {
    const r = s.active.get(e.thread)!;
    r.n.emit('message.done', { id: 'answer', role: 'assistant', text: 'Raw answer without JSON' });
    r.n.known.add('input');
    r.n.set({ ...r.n.counts, input: 1200 });
    r.n.end(ok ? 'completed' : 'interrupted');
    await Promise.resolve();
}
const openCards = (s: Service) => s.monitor.box.items.filter(i => i.kind === 'council' && i.state === 'open');

test('seats share the worker ceiling and respect memory opt-outs without changing the original chat', async () => {
    const { s, round, origin } = setup();
    s.settings({ ...s.db.settings, collab: { ...s.collab.cfg, maxWorkers: 1 } });
    await s.council.command({ op: 'start', setup: round });
    const c = s.council.items[0],
        noMemory = { workerMemory: false };
    for (const step of ['draft', 'draft', 'review', 'review']) {
        expect(s.active.size).toBe(1);
        expect(s.collab.freeSlots(origin)).toBe(0);
        const e = c.entries.at(-1)!;
        expect(e.step).toBe(step);
        const t = s.thread(e.thread);
        expect(claudeWorkerEnv(t, noMemory)).toEqual({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' });
        expect(codexThreadConfig(t, undefined, noMemory).config).toMatchObject({
            'memories.use_memories': false,
            'memories.generate_memories': false,
        });
        await settle(s, e);
    }
    expect(c.phase).toBe('deciding');
    expect(s.collab.freeSlots(origin)).toBe(1);
    expect(claudeWorkerEnv(s.thread(origin), noMemory)).toBeUndefined();
    expect(codexThreadConfig(s.thread(origin), undefined, noMemory)).toEqual({});
});

test('fake Codex and Claude discuss independently, review the other seat and leave synthesis to the user', async () => {
    const { s, origin, round, seat } = setup(true);
    const id = await s.council.command({ op: 'start', setup: { ...round, synthesis: seat } });
    const c = s.council.items[0];
    expect(c.id).toBe(id);
    await vi.waitFor(() => expect(c.phase).toBe('deciding'), { timeout: 20000 });
    expect(c.entries.map(e => e.step)).toEqual(['draft', 'draft', 'review', 'review', 'synthesis']);
    for (const e of c.entries) {
        const t = s.thread(e.thread);
        expect(t).toMatchObject({
            workerAccess: 'read',
            options: { permission: 'read' },
            council: { id, origin },
        });
        expect(t.delegatedFrom).toBeUndefined();
        expect(s.collab.endpoint(t.id)).toBeUndefined();
        if (e.step === 'draft') expect(parseProposal(e.text)?.summary).toContain('Proposal from fixture');
        if (e.step === 'review') {
            expect(e.labels).toEqual([1 - e.seat]);
            expect(parseReview(e.text, e.labels!)?.recommend).toBe(1 - e.seat);
        }
    }
    expect(parseSynthesis(c.entries[4].text)?.summary).toBe('Combined fixture proposal');
    expect(floatCard(s.monitor.box.items)).toMatchObject({ action: 'open', item: { thread: origin } });
    await s.council.command({ op: 'defer', id: c.id });
    expect(openCards(s)).toHaveLength(1);
    expect(floatCard(s.monitor.box.items)).toBeUndefined();
    await s.council.command({ op: 'revise', id: c.id, feedback: 'Cover a restart.' });
    expect(openCards(s)).toHaveLength(0);
    await vi.waitFor(() => expect(c.phase).toBe('deciding'), { timeout: 20000 });
    expect(c.entries).toHaveLength(10);
    expect(new Set(c.entries.map(e => e.thread)).size).toBe(10);
    expect(c.entries[5].text).toContain('(revised)');
    await expect(s.council.command({ op: 'revise', id: c.id, feedback: 'Extra round' })).rejects.toThrow();
    await s.council.command({ op: 'adopt', id: c.id, seat: -1 });
    expect(openCards(s)).toHaveLength(0);
    expect(s.snapshot().councils?.[0].decision?.seat).toBe(-1);
    expect(s.db.logs[origin] ?? []).toHaveLength(0);
    expect(s.db.state.tasks).toHaveLength(0);
    expect(s.thread(origin).workerReports).toBeUndefined();
    expect(s.active.size).toBe(0);
}, 45000);

test('do not create partial batches, use ACP without consent, attach a council to a seat or mutate an active transcript', async () => {
    const { s, origin, round, seat } = setup();
    const acp = {
        ...s.db.settings.islands[0],
        id: uuid(),
        provider: 'acp' as const,
        preset: 'custom-acp',
        exe: path.join(s.db.root, 'fixture.exe'),
        args: ['acp'],
    };
    s.settings({ ...s.db.settings, islands: [...s.db.settings.islands, acp] });
    for (const patch of [
        { synthesis: { ...seat, island: acp.id } },
        { seats: [seat, { ...seat, permission: 'full' }] },
        { seats: [seat] },
        { question: ' ' },
        { rounds: 3 },
    ])
        await expect(
            s.council.command({ op: 'start', setup: { ...round, ...patch } as CouncilSetup }),
        ).rejects.toThrow();
    expect(s.db.state.threads).toHaveLength(1);
    await s.council.command({ op: 'start', setup: round });
    const c = s.council.items[0],
        child = c.entries[0].thread;
    expect(() => s.tasks.command({ op: 'fromThread', thread: origin, title: 'Draft', goal: 'Wait' })).toThrow(
        'THREAD_BUSY',
    );
    expect(() => s.relayDraft(origin)).toThrow();
    for (const key of [origin, child]) {
        expect(() => s.remove(key)).toThrow('THREAD_BUSY');
        await expect(s.council.command({ op: 'start', setup: { ...round, origin: key } })).rejects.toThrow();
    }
    await expect(s.steer(child, s.active.get(child)!.localTurn!, 'Continue')).rejects.toThrow();
    await s.council.command({ op: 'stop', id: c.id });
    expect(s.active.size).toBe(0);
    expect(c.phase).toBe('stopped');
    await expect(s.interactive(child, 'Continue', s.thread(child).options)).rejects.toThrow();
    expect(c.entries).toHaveLength(2);
    s.remove(origin);
    expect(s.council.items).toHaveLength(0);
});

test('a quota hold before the first batch creates no work and only a manual retry starts seats', async () => {
    const { s, round, origin } = setup();
    const hold = vi.spyOn(s.limits, 'executionHeld').mockReturnValue(true);
    await s.council.command({ op: 'start', setup: round });
    const c = s.council.items[0];
    expect(c.pausedFor).toBe('quota');
    expect(c.entries).toHaveLength(0);
    expect(openCards(s)[0].thread).toBe(origin);
    hold.mockRestore();
    expect(s.active.size).toBe(0);
    await s.council.command({ op: 'retry', id: c.id });
    expect(openCards(s)).toHaveLength(0);
    expect(s.active.size).toBe(2);
    await s.council.command({ op: 'stop', id: c.id });
});

test('retry only the failed seat; check total usage between steps, not during the batch', async () => {
    const { s, round } = setup();
    await s.council.command({ op: 'start', setup: { ...round, cap: 5000 } });
    const c = s.council.items[0],
        id = c.id;
    await settle(s, c.entries[0]);
    await settle(s, c.entries[1], false);
    expect(c.pausedFor).toBe('interrupted');
    await s.council.command({ op: 'retry', id });
    expect(c.entries).toHaveLength(3);
    expect(c.entries[2].seat).toBe(1);
    await settle(s, c.entries[2]);
    expect(c.phase).toBe('reviewing');
    await settle(s, c.entries[3]);
    await settle(s, c.entries[4]);
    expect(c.phase).toBe('deciding');
    expect(c.entries[0].text).toBe('Raw answer without JSON');
    await s.council.command({ op: 'revise', id, feedback: 'Adapt.' });
    expect(c.pausedFor).toBe('budget');
    expect(s.active.size).toBe(0);
    await s.council.command({ op: 'retry', id, cap: null });
    expect(c.phase).toBe('drafting');
    expect(s.active.size).toBe(2);
    await s.council.command({ op: 'stop', id });
});

test('a restart never dispatches work, preserves completed seats and permits an explicit retry', async () => {
    const { s, round, root, seat } = setup();
    await s.council.command({ op: 'start', setup: round });
    const before = s.council.items[0];
    await settle(s, before.entries[0]);
    s.close();
    services.delete(s);
    const next = open(root);
    block(next, seat.island);
    const c = next.council.items[0];
    expect(c).toMatchObject({ id: before.id, phase: 'paused', pausedFor: 'interrupted' });
    expect(c.entries.map(e => e.status)).toEqual(['completed', 'failed']);
    expect(openCards(next)).toHaveLength(1);
    expect(next.active.size).toBe(0);
    await next.council.command({ op: 'retry', id: c.id });
    expect(next.active.size).toBe(1);
    await settle(next, c.entries[2], false);
    expect(openCards(next)).toHaveLength(1);
    await next.council.command({ op: 'stop', id: c.id });
    expect(openCards(next)).toHaveLength(0);
});

test('a malformed council file is preserved for recovery without blocking normal conversations', () => {
    const root = tempDir(path.resolve('.cache/test/council-file-'));
    const bad = JSON.stringify([{ origin: 'invalid' }]);
    fs.writeFileSync(path.join(root, 'council.json'), bad);
    expect(new CouncilStore(root).items).toEqual([]);
    const backup = fs.readdirSync(root).find(file => file.startsWith('council.json.invalid-'));
    expect(fs.readFileSync(path.join(root, backup!), 'utf8')).toBe(bad);
});

import { islandPng } from '../../src/main/island-png';
import { audience } from '../../src/shared/attachments';
import { councilRecipients } from '../../src/shared/council';
test('read-only seats share text but only consenting image routes receive bytes, including reviews', async () => {
    const { s, round, root, seat } = setup();
    s.models[seat.island] = [
        { model: 'vision', default: true, efforts: [], images: true },
        { model: 'text', default: false, efforts: [], images: false },
    ];
    round.seats = [
        { ...seat, model: 'vision' },
        { ...seat, model: 'text' },
    ];
    const image = { name: 'tile.png', mime: 'image/png', data: islandPng(16).toString('base64') } as const;
    const attachments = {
        images: [image],
        files: [{ name: 'notes.md', text: 'shared-note' }],
        confirm: audience(councilRecipients(s.index(), round.seats), true),
    };
    await expect(
        s.council.command({ op: 'start', setup: round, attachments: { ...attachments, confirm: '' } }),
    ).rejects.toThrow();
    expect(s.active.size).toBe(0);
    await s.council.command({ op: 'start', setup: round, attachments });
    const c = s.council.items[0];
    expect(new CouncilStore(root).items[0].attachments?.receive).toEqual([true, false]);
    expect(JSON.stringify(c)).not.toContain(image.data);
    for (const step of ['draft', 'review']) {
        const batch = c.entries.filter(e => e.step === step);
        expect(batch).toHaveLength(2);
        for (const e of batch) {
            const run = s.active.get(e.thread)!;
            expect(run.text).toContain('shared-note');
            expect(run.options.permission).toBe('read');
            expect(run.images).toEqual(e.seat === 0 ? [image] : undefined);
            await settle(s, e);
        }
    }
    expect(c.phase).toBe('deciding');
});
